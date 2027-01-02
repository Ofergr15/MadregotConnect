import type { SupabaseClient } from '@supabase/supabase-js';
import { STAFF_ROLES, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isProtectedEmail } from '@/lib/constants';
import { errorCode, failedSteps, withCode } from '@/lib/errors/swallowed';
import { decrypt } from '@/lib/encryption';
import { getValidStravaToken } from '@/lib/strava/enrich';
import { stravaOAuthFetch } from '@/lib/outbound/strava-gateway';
import { forgetOwnAppleLink } from '@/lib/account/apple-link';
import { closeChats, eraseChatMessages, type ChatEraseReport } from '@/lib/account/chat-erase';
import { selfDeleteErasesChats } from '@/lib/account/chat-switch';
import { claimOwnRequests, eraseIdentityCopies, eraseSignInTraces, FORMER_MEMBER } from '@/lib/account/leftovers';
import {
  OUR_REASONS, SELF_DELETE_BLOCKED_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON, SELF_DELETE_REASON, SELF_DELETE_UNFINISHED_REASON,
  SELF_DELETE_UNREAD_REASON, besideWords, holds, ourReason, stoppedBy, theirWords,
} from '@/lib/account/stop-reason';
import { eraseEverything, erasePlacesAgain } from '@/lib/account/self-erase';
import { FORGET_TIMEOUT_MS, forgetAnalyticsPerson, type ForgetReport } from '@/lib/analytics/posthog-forget';
import { OUT_OF_TIME } from '@/lib/account/self-erase/steps';
import { DELETED_EMAIL, eraseYouthData, youthFormsToErase } from '@/lib/account/youth-data';
import { provenAddresses } from '@/lib/account/proven-address';
import { eraseHealthFiles } from '@/lib/health-declaration/files';
import { eraseFaces } from '@/lib/photos/erase-faces';
import { getStreamServerClient } from '@/lib/stream/server';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { dropHistoryCursor } from '@/lib/garmin/history-schedule';
import { releaseBeforeLeaving } from '@/lib/academy/release-trainees';
import { ownLogins } from '@/lib/admin/logins';
import { deleteAuthUsersByEmail, softRemove, stravaLoginEmail, purgeSleeping } from '@/lib/admin/purge-athlete';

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
 *  02a. What they signed about their health (health_declarations, and its files). Fails → stop, the account as it was.
 *  02b. What was decided about their results, with the admins' notes (result_approvals, its log goes along). Fails → stop, the same.
 *      Only that a champions or a 2000 m result was turned down, or waits, stays, with nobody's name (`clearResultApprovals`).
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
 *     phone's device credentials stop working. Right after the anonymise, and once more here. Never before it: see revokeDevices.
 *  5b. eraseMemberContent: activity_streams traces, the laps of the runs, sleep and resting heart rate, comment text, avatar + feed uploads.
 *  0. (first, see below) The Supabase auth user(s) deleted — the session's address, the row's, the Strava one —
 *     so the refresh token dies and the next sign-in creates nobody.
 * With `everything` (the switch `self_delete_everything`, read by the route; off = exactly the list above) also:
 *  00a. eraseFaces (lib/photos/erase-faces): the face templates at Amazon, the selfie and crops, then the rows. First of all, also
 *     before 00 and before the people they coach are released: a stop here changes nothing for anybody else. Fails → stop: the login
 *     works, and trying again carries on.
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
 *  6. Their second account, if staff joined one into this one (lib/admin/sleeping-accounts): all of it, with its login.
 *  9. Last of all: PostHog is asked to remove the person by their login id and athlete id (lib/analytics/posthog-forget), only when
 *     POSTHOG_ERASE_API_KEY is set. Like Strava's answer it is only reported (`analytics`, and the log): never in `failed`.
 * Without `everything`, for somebody whose deletion had started with it and stopped: nothing is touched while their face rows are
 * there, and the request stays open (holdFaces). After the login: the rest is finished, and those rows stay.
 * Whether there are any was not read: this try ends, nothing is touched or written, and the next one starts fresh. After the
 * login they may not be able to try again: the rest is finished, those rows stay, and the request stays open and says so.
 * Garmin has no deregistration call in this codebase; its credential is erased (2 + 3).
 * A step that fails after the login: the request stays open until every step has ended well, with `everything` or without. With it
 * the staff are told as well (the route). `anonymise_athlete` itself fails: a request is open too, and signing in again finishes it.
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
export { DELETED_EMAIL, SELF_DELETE_BLOCKED_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON, SELF_DELETE_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON };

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
  /** With `everything`: what PostHog answered. 'skipped' = no key is set. A failure changes nothing else.
   * `athleteIdOnly`: this try deleted no login (an earlier one did), so a profile under the login id was not asked for. */
  analytics?: ForgetReport & { athleteIdOnly?: true };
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
    if (!missing(e as { code?: string })) failed.push(`activities: ${withCode(e)}`);
  }
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db.from('activity_streams').delete().in('activity_id', ids.slice(i, i + 200));
    if (error && !missing(error)) { failed.push(`activity_streams: ${withCode(error)}`); break; }
  }
  // In parts, and only runs that still hold laps: one write over years of runs could run out of time after the login is gone.
  try {
    const held = (await fetchAllRows<{ id: string }>((from, to) => db.from('athlete_activities').select('id').eq('athlete_id', athleteId).not('laps', 'is', null).order('id').range(from, to) as never)).map((a) => a.id);
    for (let i = 0; i < held.length; i += 200) {
      const { error } = await db.from('athlete_activities').update({ laps: null }).in('id', held.slice(i, i + 200)).eq('athlete_id', athleteId);
      if (error) throw error;
    }
  } catch (e) {
    if (!missing(e as { code?: string })) failed.push(`laps: ${withCode(e)}`);
  }
  const { error: bodyErr } = await db.from('athlete_wellness').delete().eq('athlete_id', athleteId);
  if (bodyErr && !missing(bodyErr)) failed.push(`athlete_wellness: ${withCode(bodyErr)}`);

  const at = new Date().toISOString();
  const { error: c1 } = await db.from('feed_comments').update({ body: '', deleted_at: at }).eq('athlete_id', athleteId).is('deleted_at', null);
  const { error: c2 } = c1 ? { error: null } : await db.from('feed_comments').update({ body: '' }).eq('athlete_id', athleteId);
  const cErr = c1 ?? c2;
  if (cErr && !missing(cErr)) failed.push(`feed_comments: ${withCode(cErr)}`);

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

/**
 * Cut the member's Garmin connection on our side (step 6). Idempotent: a second run finds no
 * credential and nothing pending. Never throws; problems go to `failed`.
 */
export async function stopGarminSync(db: SupabaseClient, athleteId: string, failed: string[]): Promise<number> {
  const { error: credErr } = await db.from('athletes').update({ garmin_auth: null }).eq('id', athleteId);
  if (credErr && !missing(credErr)) failed.push(`garmin_auth: ${withCode(credErr)}`);

  let cancelled = 0;
  const { data, error } = await db.from('plan_push_status')
    .update({ state: 'skipped', error_code: 'account_deleted', retry_at: null, updated_at: new Date().toISOString() })
    .eq('athlete_id', athleteId)
    .in('state', ['pending', 'backoff'])
    .select('version_id');
  if (error && !missing(error)) failed.push(`plan_push_status: ${withCode(error)}`);
  else cancelled = ((data ?? []) as unknown[]).length;

  await dropHistoryCursor(db as never, athleteId);
  return cancelled;
}

interface Ask { id: string; reason: string | null }
/** The member's open deletion request(s), read BEFORE anonymise closes them (step 8 claims them). Null = not read. */
async function pendingRequests(db: SupabaseClient, athleteId: string): Promise<Ask[] | null> {
  const { data, error } = await db.from('account_deletion_requests').select('id, reason').eq('athlete_id', athleteId).eq('status', 'pending');
  return error ? null : ((data ?? []) as Ask[]);
}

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

/** These stand beside the member's own words: the account is alive, or this deletion does not erase them. */
const BESIDE: readonly string[] = [SELF_DELETE_BLOCKED_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON];

/**
 * The deletion could not be finished now: one open request says so, until it is. false = no open request carries a reason of ours, also
 * when one is open: nobody would know that a deletion started. Tried twice.
 * A request they had sent before gets our reason too: that a deletion started has to be known later (holdFaces). Stopped at the
 * faces the account is alive, so their own words stay beside it, until the deletion erases them (self-erase/words).
 */
export async function keepRequestOpen(db: SupabaseClient, athleteId: string, reason = SELF_DELETE_BLOCKED_REASON): Promise<boolean> {
  let why: unknown = null;
  for (let round = 0; round < 2; round++) {
    try {
      const { data: open, error: unread } = await db.from('account_deletion_requests').select('id, reason').eq('athlete_id', athleteId).eq('status', 'pending');
      if (unread) { why = unread; continue; }
      const rows = (open ?? []) as Ask[];
      if (rows.some((r) => holds(r.reason) || ourReason(r.reason) === reason)) return true;
      // None is open: a new one. 23505 = one pending per member (193), somebody just wrote it: the next round puts the reason on it.
      const { error } = rows.length
        ? await db.from('account_deletion_requests').update({ reason: BESIDE.includes(reason) ? besideWords(reason, theirWords(rows[0].reason)) : reason }).eq('id', rows[0].id).eq('athlete_id', athleteId)
        : await db.from('account_deletion_requests').insert({ athlete_id: athleteId, reason, status: 'pending' });
      if (!error) return true;
      why = error;
    } catch (e) { why = e; }
  }
  console.error(`[account/delete] ${athleteId}: no open request says that the deletion started:`, errorCode(why));
  return false;
}

/** Whose faces there are was not read. Not a deletion that stopped, so not one of `facesLeft`: with the login still there nothing was touched. */
const FACES_UNREAD = 'faces unread: ';
export const facesUnread = (r: Pick<SelfDeleteResult, 'failed'>): boolean => r.failed.some((f) => f.startsWith(FACES_UNREAD));

const FACES_HELD = 'faces: held: ';
/** With the switch off: a deletion that had stopped before was not carried on, so that the template ids stay known. */
export const facesHeld = (r: Pick<SelfDeleteResult, 'failed'>): boolean => r.failed.some((f) => f.startsWith(FACES_HELD));

/**
 * With `everything` off the face rows are deleted and nobody is told at Amazon. For somebody whose deletion had started with
 * it on, and stopped, those rows are the only record of what is still there: they stay. The reason to hold them, or null.
 * Any request of theirs counts, also one they took back. A read that fails (FACES_UNREAD) leaves the rows for this try only:
 * else one bad read would hold every later try of somebody whose deletion never began.
 */
async function holdFaces(db: SupabaseClient, athleteId: string): Promise<string | null> {
  try {
    let asked: Array<{ reason: string | null }>;
    try {
      asked = await fetchAllRows((from, to) => db.from('account_deletion_requests').select('id, reason').eq('athlete_id', athleteId).like('reason', OUR_REASONS).order('id').range(from, to) as never);
    } catch (e) { return missing(e as { code?: string }) ? null : `${FACES_UNREAD}the requests`; }
    if (!asked.some((r) => holds(r.reason))) return null;
    for (const table of ['athlete_faces', 'detected_faces']) {
      const { data, error } = await db.from(table).select('id').eq('athlete_id', athleteId).limit(1);
      if (error && !missing(error)) return `${FACES_UNREAD}${table}`;
      if (data?.length) return `${FACES_HELD}a deletion that stopped before has rows in ${table}`;
    }
    return null;
  } catch {
    return FACES_UNREAD;
  }
}

/**
 * Their phones: no more notices, and what the phone or the watch holds stops working. Repeatable: only those still live.
 * NOT while the account is alive: the app sends its registration once and not again at the next open, so a phone that was
 * taken off for a deletion that then stopped would stay silent until they sign out.
 */
async function revokeDevices(db: SupabaseClient, athleteId: string): Promise<{ revoked: number; failed: string[] }> {
  const failed: string[] = [];
  let revoked = 0;
  const at = new Date().toISOString();
  try {
    const live = await fetchAllRows<{ id: string }>((from, to) => db.from(WATCH_TABLES.devices).select('id').eq('athlete_id', athleteId).is('revoked_at', null).order('id').range(from, to) as never);
    for (const d of live) {
      // The keys first: a phone whose keys were not reached is still live, so the next look finds it again.
      const { error: e2 } = await db.from(WATCH_TABLES.tokens).update({ revoked_at: at }).eq('device_id', d.id).is('revoked_at', null);
      const { error: e1 } = e2 ? { error: null } : await db.from(WATCH_TABLES.devices).update({ revoked_at: at }).eq('id', d.id);
      if (e1 || e2) failed.push(`device ${d.id}: ${withCode(e1 ?? e2)}`); else revoked++;
    }
  } catch (e) {
    if (!missing(e as { code?: string })) failed.push(`devices: ${withCode(e)}`);
  }
  return { revoked, failed };
}

/** Their own request, which `anonymise_athlete` has just closed, is open again until the last step; with none, a new one. A failure is
 *  only logged: the deletion goes on. Without `everything` their words stay, and a reason that holds face rows is not written over. */
async function openUntilDone(db: SupabaseClient, athleteId: string, asked: Ask[], everything: boolean): Promise<void> {
  const reason = everything ? SELF_DELETE_UNFINISHED_REASON : SELF_DELETE_LOGIN_GONE_REASON;
  const [mine] = asked;
  if (mine) {
    const text = everything ? reason : holds(mine.reason) ? mine.reason : besideWords(reason, theirWords(mine.reason));
    try {
      const { error } = await db.from('account_deletion_requests').update({ status: 'pending', reason: text }).eq('id', mine.id).eq('athlete_id', athleteId);
      if (!error) return;
      console.error(`[account/delete] ${athleteId}: their request was not opened again:`, errorCode(error));
    } catch (e) { console.error(`[account/delete] ${athleteId}: their request was not opened again:`, errorCode(e)); }
  }
  await keepRequestOpen(db, athleteId, reason); // it logs its own failure
}

/** Closed requests that still say "to be finished": what the member wrote is left, or that they deleted the account. */
async function dropStopReason(db: SupabaseClient, athleteId: string, requestIds: string[]): Promise<void> {
  const { data, error } = await db.from('account_deletion_requests').select('id, reason').in('id', requestIds).eq('athlete_id', athleteId);
  let why: unknown = error;
  for (const r of (data ?? []) as Ask[]) {
    if (!stoppedBy(r.reason) || holds(r.reason)) continue;
    const { error: e } = await db.from('account_deletion_requests').update({ reason: theirWords(r.reason) ?? SELF_DELETE_REASON }).eq('id', r.id).eq('athlete_id', athleteId);
    why = why ?? e;
  }
  if (why) console.error(`[account/delete] ${athleteId}: a closed request still says that it is open:`, errorCode(why));
}

/**
 * Step 8: write the deletion to the deletion ledger. `requestIds` = the requests that were pending
 * before anonymise closed them: they get `handled_by` = the member; with none, a new `done` row is
 * inserted. `own`: the reason becomes ours too, over what they wrote or "did not finish". Without it only a reason that said the
 * deletion was not finished goes, and their words stay. Never throws.
 */
export async function auditSelfDelete(db: SupabaseClient, athleteId: string, requestIds: string[], startedAt: string, own = false): Promise<'request_closed' | 'inserted' | 'failed'> {
  const now = new Date().toISOString();
  try {
    if (requestIds.length > 0) {
      const { error } = await db.from('account_deletion_requests')
        .update({ status: 'done', handled_by: athleteId, handled_at: now, ...(own ? { reason: SELF_DELETE_REASON } : {}) })
        .in('id', requestIds)
        .eq('athlete_id', athleteId);
      if (error) return 'failed';
      if (!own) await dropStopReason(db, athleteId, requestIds);
      return 'request_closed';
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
  if (cardError) return missing(cardError) ? null : `academy_characterizations: ${withCode(cardError)}`;
  const ids = ((cards ?? []) as Array<{ id: string }>).map((c) => c.id);
  if (!ids.length) return null;
  const { error } = await db.from('academy_characterizations').delete().in('candidate_id', ids);
  return error && !missing(error) ? `academy_characterizations: ${withCode(error)}` : null;
}

/** What they signed about their health (migration 466): the drawing and the PDF first, then their name, answers and the words. The person's row stays, so nothing cascades. */
export async function eraseHealthDeclarations(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const files = await eraseHealthFiles(db, athleteId);
  if (files) return files; // the rows stay, so that a retry is a retry
  const { error } = await db.from('health_declarations').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `health_declarations: ${withCode(error)}` : null;
}

/** What was decided about their results (migration 468), with the admins' own words in its log: the log goes with the row. */
export async function eraseResultApprovals(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { error } = await db.from('result_approvals').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `result_approvals: ${error.message}` : null;
}

/** A kept row names nobody: only `result_key` leads to the result, which stays in its own table with its time. The table asks for an id or a name, so it gets the name of every deleted account. */
export const approvalOfNobody = (at: string) => ({
  athlete_id: null, runner_name: FORMER_MEMBER, activity_id: null, start_at: null, distance_m: null, duration_s: null,
  decided_at: null, decided_by: null, told_at: at, reminded_at: at, updated_at: at, // told and reminded: no admin is sent anything about it
});

/**
 * For a member who deletes themselves. Their champions and 2000 m results stay in the club's lists with no name, so one that was turned
 * down or still waits must stay out of them: of those rows the state is kept, cleared of the person, and their log goes. All the rest is deleted.
 */
export async function clearResultApprovals(db: SupabaseClient, athleteId: string): Promise<string | null> {
  try {
    const held = (await fetchAllRows<{ id: string }>((from, to) => db.from('result_approvals').select('id').eq('athlete_id', athleteId)
      .in('table_key', ['champions', 'test2000']).in('status', ['waiting', 'rejected']).order('id').range(from, to) as never)).map((r) => r.id);
    for (let i = 0; i < held.length; i += 100) {
      const ids = held.slice(i, i + 100);
      const log = () => db.from('result_approval_events').delete().in('approval_id', ids);
      const before = await log(); // first: a row that was cleared is not found again by a retry
      if (before.error) throw before.error;
      const cleared = await db.from('result_approvals').update(approvalOfNobody(new Date().toISOString())).in('id', ids).eq('athlete_id', athleteId).in('status', ['waiting', 'rejected']);
      if (cleared.error) throw cleared.error;
      const after = await log(); // what an admin wrote between the two
      if (after.error) throw after.error;
    }
  } catch (err) {
    const error = err as { code?: string; message?: string };
    if (!missing(error as { code?: string })) return `result_approvals: ${error.message}`;
  }
  return eraseResultApprovals(db, athleteId);
}

/** The packs they lead. Their own rows only; who leads a pack with them stays. */
export async function dropPackLeader(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { error } = await db.from('pack_leaders').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `pack_leaders: ${withCode(error)}` : null;
}

/** With `everything`: the time for what is at other companies, before the login goes; and no call for a face starts after the second. */
const OUTSIDE_MS = 20_000;
const SECOND_LOOK_MS = 52_000;
/** The second look at the places ends before that of the faces, so that a slow one leaves the faces their time. */
const PLACES_AGAIN_MS = 44_000;
/** With `everything`: the login goes before this or not in this request, so that the 60 s limit never falls between it and the anonymise. */
const LOGIN_BY_MS = 30_000;
/** The last step ends before this, inside the 60 s limit. */
const ANALYTICS_BY_MS = 56_000;
const TOO_LATE = 'time: too late to go on, the next try has less to do';

export async function selfDeleteAccount(db: SupabaseClient, row: SelfRow, sessionEmail: string | null, opts: { resume?: boolean; everything?: boolean; provenOnly?: boolean } = {}): Promise<SelfDeleteResult> {
  const failed: string[] = [];
  const startedAt = new Date().toISOString();
  const held = opts.everything ? null : await holdFaces(db, row.id);
  if (held && !opts.resume) return { ok: false, error: held, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: [held] };
  if (held) failed.push(held); // the login is gone: the rest goes on, without the face rows
  // The faces first (`everything`): when they stop the deletion, nothing has changed yet, also not for the people this member coaches.
  const from = Date.now();
  const erased = opts.everything ? await eraseFaces(db, row.id, { until: from + OUTSIDE_MS }) : null;
  const faces = (erased?.failed ?? []).map((f) => `${erased?.unread ? FACES_UNREAD : 'faces: '}${f}`);
  if (faces.length && !opts.resume) return { ok: false, error: faces.join('; '), stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: faces };
  failed.push(...faces); // on a resume the login is gone: reported, and the rest goes on
  // Staff are refused before this, but somebody who used to coach may still have trainees. While the login works, so
  // they can try again. On a resume the login is gone: `softRemove` below does it, and a failure there is reported.
  const stop = opts.resume ? null : await releaseBeforeLeaving(db, { id: row.id }, row.id);
  if (stop) return { ok: false, error: stop.code, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: [stop.code] };
  const asked = (await pendingRequests(db, row.id)) ?? []; // not read: `openUntilDone` opens one, and the last step reads again
  // Not on a resume: this already succeeded, and a request with the same address may by now be a new one.
  const claimError = opts.resume ? null : await claimOwnRequests(db, row.id, [sessionEmail, row.email]);
  if (claimError) return { ok: false, error: claimError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: [claimError] };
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
  const approvalError = await clearResultApprovals(db, row.id) && await clearResultApprovals(db, row.id); // asked again once
  if (approvalError && !opts.resume) return { ok: false, error: approvalError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [approvalError], ...(opts.everything ? { youthFormsKept: forms.kept, youthFormsErased: youth.erased } : {}) };
  if (approvalError) failed.push(approvalError);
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
  const auth = own.error ? { deleted: 0, ids: [], error: own.error } : await deleteAuthUsersByEmail(db, own.emails);
  // One of their logins may have gone before another failed, perhaps the one they sign in with: an open request says so.
  if (auth.error && !opts.resume && auth.deleted > 0) await keepRequestOpen(db, row.id, SELF_DELETE_NOT_ANONYMISED_REASON);
  if (auth.error && !opts.resume) return { ok: false, error: `auth: ${auth.error}`, stravaDeauthorized, devicesRevoked: 0, authUsers: auth.deleted, ...chatPart, failed: [`auth: ${auth.error}`], youthFormsKept: forms.kept, youthFormsErased: youth.erased };
  if (auth.error) failed.push(`auth: ${auth.error}`); // on a resume the row has no name any more: reported, and the rest goes on

  if (!opts.resume) {
    const { error: rpcError } = await db.rpc('anonymise_athlete', { target: row.id, admin_id: null });
    if (rpcError) {
      // The login is gone, and with it their way to hear of this or to ask again without signing in anew: an open request says so.
      await keepRequestOpen(db, row.id, SELF_DELETE_NOT_ANONYMISED_REASON);
      return { ok: false, error: `anonymise: ${withCode(rpcError)}`, stravaDeauthorized, devicesRevoked: 0, authUsers: 0, ...chatPart, failed, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
    }
    // From here they cannot ask again, and the step above closed their request. If this process is cut off, an open one says so;
    // the last step closes it.
    await openUntilDone(db, row.id, asked, !!opts.everything);
  }

  // The account is gone from here on, whatever happens to this process: the phone goes first. What fails is tried again below.
  const early = await revokeDevices(db, row.id);

  // Right after the anonymise, before anything that asks whether they still have a join request waiting.
  const leftovers = [...(await eraseIdentityCopies(db, row.id)).failed, ...(await eraseSignInTraces(db, [sessionEmail, row.email], [stravaLoginEmail(row.strava_athlete_id)]))];
  if (leftovers.length) console.error(`[account/delete] ${row.id}: copies left for the nightly job:`, failedSteps(leftovers));

  // The nightly job does not know this one, so with `everything` a failure here is a failed deletion: the staff are told and finish
  // it. Without it nobody is told and the login is gone, so it is only logged: the account is deleted, and Apple still says closed.
  const apple = await forgetOwnAppleLink(db, row.id, row.status);
  if (opts.everything) failed.push(...apple);
  else if (apple.length) console.error(`[account/delete] ${row.id}: the Apple link stayed:`, failedSteps(apple));

  const soft = await softRemove(db, row.id, row.id, { evenUnread: true });
  if (!soft.ok) failed.push(`softRemove: ${soft.error}`);

  if (chats) chatPart.chatsLeft = await closeChats(db, getStreamServerClient, row.id, chats.left);

  failed.push(...(await eraseMemberContent(db, row.id)));
  if (opts.everything && !opts.resume) failed.push(...(await erasePlacesAgain(db, row.id, from + PLACES_AGAIN_MS)).map((f) => `${PLACES_AGAIN}${f}`));

  // Not with `everything`: these rows are the only record of the templates at Amazon (eraseFaces). `held`: the same.
  for (const table of opts.everything || held ? [] : ['athlete_faces', 'detected_faces']) {
    const { error } = await db.from(table).delete().eq('athlete_id', row.id);
    if (error && !missing(error)) failed.push(`${table}: ${withCode(error)}`);
  }

  // Again: one that registered while all this ran, and what failed the first time.
  const devices = await revokeDevices(db, row.id);
  failed.push(...devices.failed);
  const devicesRevoked = early.revoked + devices.revoked;

  if (opts.everything) {
    // A phone's name is often its owner's. Also on the ones that were signed out before.
    const { error } = await db.from(WATCH_TABLES.devices).update({ device_name: null, apns_token: null }).eq('athlete_id', row.id);
    if (error && !missing(error)) failed.push(`devices: ${withCode(error)}`);
  }

  const garminRetriesCancelled = await stopGarminSync(db, row.id, failed);

  // Again: a face saved while all this ran (a selfie on its way, a photo being processed) goes too.
  const lateFaces = opts.everything && !faces.length ? (await eraseFaces(db, row.id, { until: from + SECOND_LOOK_MS })).failed.map((f) => `${AFTER_LOGIN}${f}`) : [];
  failed.push(...lateFaces);

  // A second account of theirs that staff joined into this one sleeps with their name and address on it.
  const second = await purgeSleeping(db, row.id, row.id);
  if (second) failed.push(second);

  // Not `done` while something of theirs is still here: the request stays open (keepRequestOpen).
  // Which ones are open was not read: a `done` row would leave the open one waiting for ever, so that is a failed audit.
  const open = failed.length ? null : await pendingRequests(db, row.id);
  const audit = failed.length ? undefined : !open ? 'failed' as const
    : await auditSelfDelete(db, row.id, [...new Set([...asked, ...open].map((r) => r.id))], startedAt, !!opts.everything);
  if (audit === 'failed') failed.push('audit');
  // Without `everything` the route tells nobody: here, also when a retry finds that none is open. `held`: the route writes its own reason.
  if (failed.length && !opts.everything && !held) await keepRequestOpen(db, row.id, SELF_DELETE_LOGIN_GONE_REASON);

  // After the ledger is written, so a slow answer costs nothing. Only the logins that were deleted: one that somebody else also signs in with stays.
  const analytics: SelfDeleteResult['analytics'] = opts.everything ? await forgetAnalyticsPerson([...auth.ids, row.id], Math.min(FORGET_TIMEOUT_MS, from + ANALYTICS_BY_MS - Date.now())) : undefined;
  if (analytics && analytics.outcome !== 'skipped' && !auth.ids.length) {
    analytics.athleteIdOnly = true;
    console.error(`[account/delete] ${row.id}: analytics ${analytics.outcome}, athlete id only, persons_found ${analytics.personsFound ?? 'unknown'}`);
  }

  const ok = failed.length === 0;
  return { ok, ...(ok ? {} : { error: failed.join('; ') }), ...(opts.everything ? { loginGone: true as const } : {}), stravaDeauthorized, devicesRevoked, authUsers: auth.deleted, garminRetriesCancelled, ...chatPart, audit, ...(analytics ? { analytics } : {}), failed, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
}
