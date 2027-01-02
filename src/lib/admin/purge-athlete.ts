import type { SupabaseClient } from '@supabase/supabase-js';
import { releaseBeforeLeaving } from '@/lib/academy/release-trainees';
import { ownLogins } from '@/lib/admin/logins';
import { sleepingBehind } from '@/lib/admin/sleeping-accounts';
import { eraseSignInsAt } from '@/lib/auth/sign-in-erase';
import { easyWeekEnds } from '@/lib/plans/easy-week-end';
import { eraseStoredIds } from '@/lib/account/stored-ids';
import { forgetEveningMember } from '@/lib/evening-map/store';
import { eraseHealthFiles } from '@/lib/health-declaration/files';
import { eraseYouthData, SHARED_ADDRESS, youthFormsToErase } from '@/lib/account/youth-data';
import { endChatSession } from '@/lib/stream/end-chat';

// Removing a member, the two ways (Ofer 10-21: "soft, and a sweeping delete so they're
// in nothing — with a confirmation first"). Pure lists and the two operations; the route
// (api/admin/people/delete) does the auth and the guards.
//
// SOFT: out of the club and nothing is pulled any more — status 'removed' (every
// club-facing read already filters it), the Garmin / Strava connections dropped (the sync
// reads everyone with credentials, whatever their status), push subscriptions gone. The
// history stays, and an admin can bring them back from the same screen.
//
// FULL: every row about them, in every table that has one, then the athlete row, then the
// login. Measured against prod 10-21: these are the tables with a column that IS the
// person. Columns that name somebody ELSE (a coach's `author_id` on a trainee's test) are
// deliberately not here: deleting a coach must not delete their trainees' data — those
// FKs are ON DELETE SET NULL.

export const SUBJECT_COLUMNS: Array<[table: string, column: string]> = [
  // What they did and said
  ['feed_likes', 'athlete_id'], ['feed_comments', 'athlete_id'], ['feed_items', 'author_athlete_id'],
  ['club_update_reactions', 'athlete_id'], ['club_updates', 'author_athlete_id'],
  ['survey_responses', 'athlete_id'], ['run_chats', 'athlete_id'], ['run_meetup_messages', 'athlete_id'],
  ['run_meetup_requests', 'athlete_id'], ['run_meetup_invites', 'athlete_id'], ['event_registrations', 'athlete_id'], ['workout_attendance', 'athlete_id'],
  ['health_declarations', 'athlete_id'],
  ['workout_feedback', 'athlete_id'], ['feedback', 'athlete_id'], ['store_orders', 'athlete_id'],
  // Their running
  ['activity_plan_matches', 'athlete_id'], ['race_matches', 'athlete_id'], ['race_results', 'athlete_id'],
  ['athlete_pr_exclusions', 'athlete_id'], ['athlete_pr_overrides', 'athlete_id'], ['result_approvals', 'athlete_id'], ['athlete_badges', 'athlete_id'],
  ['athlete_wellness', 'athlete_id'], ['weekly_km_snapshots', 'athlete_id'], ['benchmark_results', 'athlete_id'],
  ['evening_map_lines', 'athlete_id'], ['evening_map_squares', 'athlete_id'], ['evening_map_people', 'athlete_id'],
  ['shoes', 'athlete_id'], ['athlete_activities', 'athlete_id'],
  // Plans and the academy
  ['workout_deliveries', 'athlete_id'], ['weekly_plans', 'athlete_id'], ['academy_workout_feedback', 'athlete_id'],
  ['academy_tests', 'athlete_id'], ['academy_test_analyses', 'athlete_id'], ['academy_test_invitations', 'athlete_id'],
  ['academy_trainee_coaches', 'athlete_id'], ['academy_coach_history', 'athlete_id'], ['academy_library_favourites', 'athlete_id'],
  ['academy_payments', 'athlete_id'], ['academy_billing', 'athlete_id'], ['academy_candidates', 'athlete_id'],
  // Social graph, photos, stories
  ['athlete_follows', 'follower_id'], ['athlete_follows', 'followee_id'], ['athlete_favorites', 'athlete_id'],
  ['athlete_faces', 'athlete_id'], ['detected_faces', 'athlete_id'], ['story_instances', 'athlete_id'], ['story_testers', 'athlete_id'],
  ['athlete_pack_history', 'athlete_id'],
  // Plumbing
  ['push_subscriptions', 'athlete_id'], ['email_log', 'athlete_id'], ['onboarding_events', 'athlete_id'],
  ['client_events', 'athlete_id'], ['signup_requests', 'athlete_id'], ['sign_in_sessions', 'athlete_id'], ['member_passwords', 'athlete_id'], ['member_password_links', 'athlete_id'],
];

/** The club's posts ABOUT them (a birthday, a cheer, a celebration) — not authored by them. */
export const ABOUT_THEM_PAYLOAD_KEYS = ['honoreeId', 'birthdayOf', 'cheerFor'];

const missing = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703' || e.code === 'PGRST204');

export interface PurgeReport { removed: Record<string, number>; failed: string[]; authUsers: number }

/** What leaving writes on the row, besides the date: out, and no more data pulled. Also a leave with a reason (lib/lifecycle). */
export const SOFT_REMOVED = { status: 'removed', garmin_auth: null, strava_auth: null } as const;

/**
 * Soft: out of the club and no more data pulled. Whoever they coach is released first, or nothing changes.
 * `evenUnread`: only for a member deleting their own account. Their login is gone and the row is anonymous
 * by then, so stopping would leave them half removed; a date that could not be read becomes today's.
 */
export async function softRemove(db: SupabaseClient, athleteId: string, actorId: string | null = null, { evenUnread = false }: { evenUnread?: boolean } = {}): Promise<{ ok: boolean; error?: string; code?: 'trainees_not_released' }> {
  // Read before anything changes: a date that was not read would be written over.
  const { data: was, error: wasError } = await db.from('athletes').select('status, removed_at').eq('id', athleteId).maybeSingle();
  if (wasError && !missing(wasError) && !evenUnread) return { ok: false, error: wasError.message };
  const stop = await releaseBeforeLeaving(db, { id: athleteId }, actorId);
  if (stop) return { ok: false, ...stop };
  const patch = SOFT_REMOVED;
  const endEasy = await easyWeekEnds(db, athleteId, actorId);
  // removed_at (migration 209) dates the leave for the club's numbers; before it is pasted, without it.
  // Somebody already out keeps the first date: a second removal does not move the month they left.
  const dated = was?.status === 'removed' && !!was.removed_at;
  let { error } = await db.from('athletes').update(dated ? patch : { ...patch, removed_at: new Date().toISOString() }).eq('id', athleteId);
  if (missing(error)) ({ error } = await db.from('athletes').update(patch).eq('id', athleteId));
  if (error) return { ok: false, error: error.message };
  await endEasy();
  await db.from('push_subscriptions').delete().eq('athlete_id', athleteId);
  await forgetEveningMember(db, athleteId);
  // Not when they delete their own account: that has its own step for the chats, and its own time (lib/account/self-delete).
  if (!evenUnread) await endChatSession(athleteId, db); // best effort, logged there
  return { ok: true };
}

/** Full: every row about them, the athlete row, and their login(s). */
export async function purgeAthlete(db: SupabaseClient, a: { id: string; email: string | null; strava_athlete_id: number | null }, actorId: string | null = null): Promise<PurgeReport & { ok: boolean; error?: string; code?: 'trainees_not_released' | 'blocked' }> {
  const removed: Record<string, number> = {};
  const failed: string[] = [];
  // Their second account, which staff joined into this one. First: it stops here and the admin presses again, or it is gone.
  const second = await purgeSleeping(db, a.id, actorId);
  if (second) return { ok: false, error: second, removed, failed: [second], authUsers: 0 };
  // Forms on their address that may be somebody else's: nothing is deleted.
  const own21 = await youthFormsToErase(db, a.id, [a.email]);
  if (own21.error) return { ok: false, error: own21.error, removed, failed: [own21.error], authUsers: 0 };
  if (own21.unsure) return { ok: false, error: SHARED_ADDRESS, code: 'blocked', removed, failed, authUsers: 0 };
  const stop = await releaseBeforeLeaving(db, { id: a.id }, actorId);
  if (stop) return { ok: false, ...stop, removed, failed, authUsers: 0 };
  // The under-21 form (health answers, a parent's details) has no athlete_id: only the address on their row finds it, and
  // that row is about to go. So it is first, and if it fails the rest stays and the admin can press again.
  const youth = await eraseYouthData(db, a.id, own21.forms);
  if (youth.erased) removed.u21_registrations = youth.erased;
  if (youth.failed.length) return { ok: false, error: youth.failed.join('; '), removed, failed: youth.failed, authUsers: 0 };
  // The files of a health declaration do not go with its rows. The same: first, or the admin presses again.
  const health = await eraseHealthFiles(db, a.id);
  if (health) return { ok: false, error: health, removed, failed: [health], authUsers: 0 };
  // What was decided about their results: no key ties it to their row, so it would stay with nobody to press again for.
  const eraseApprovals = () => db.from('result_approvals').delete().eq('athlete_id', a.id).select('athlete_id');
  let approvals = await eraseApprovals();
  if (approvals.error && !missing(approvals.error)) approvals = await eraseApprovals(); // asked again once
  if (approvals.error && !missing(approvals.error)) {
    const why = `result_approvals.athlete_id: ${approvals.error.message}`;
    return { ok: false, error: why, removed, failed: [why], authUsers: 0 };
  }
  if (approvals.data?.length) removed.result_approvals = approvals.data.length;
  // Before the rows go: they are what says which easy runs are on the watch.
  await (await easyWeekEnds(db, a.id, actorId))();
  for (const key of ABOUT_THEM_PAYLOAD_KEYS) {
    const { data, error } = await db.from('feed_items').delete().eq(`payload->>${key}`, a.id).select('id');
    if (error && !missing(error)) failed.push(`feed_items.payload.${key}`);
    else if (data?.length) removed[`feed_items (${key})`] = data.length;
  }
  for (const [table, column] of SUBJECT_COLUMNS) {
    const { data, error } = await db.from(table).delete().eq(column, a.id).select(column);
    if (error) { if (!missing(error)) failed.push(`${table}.${column}: ${error.message}`); continue; }
    if (data?.length) removed[table] = (removed[table] ?? 0) + data.length;
  }
  const { error } = await db.from('athletes').delete().eq('id', a.id);
  if (error) return { ok: false, error: error.message, removed, failed, authUsers: 0 };
  // Kept under their id with no column for it. After their row: while the person is still there, so are their switches.
  const stored = await eraseStoredIds(db, a.id);
  Object.assign(removed, stored.removed);
  failed.push(...stored.failed);
  // Their login: the real address, and the synthetic one a Strava sign-in made.
  // Never one another row still signs in with (lib/admin/logins).
  // A legacy `coaches` row does not keep it, as before: that is the same person.
  const own = await ownLogins(db, a, { coachRowGoes: true });
  const { deleted: authUsers, error: deleteError } = await deleteAuthUsersByEmail(db, own.emails);
  const authError = own.error ?? deleteError;
  if (authError) failed.push(`auth: ${authError}`);
  failed.push(...(await eraseSignInsAt(db, [a.email, stravaLoginEmail(a.strava_athlete_id)])));
  return { ok: true, removed, failed, authUsers };
}

/** The accounts that sleep behind this one (lib/admin/sleeping-accounts) are the same person's: all of each goes. What stopped it, or null. */
export async function purgeSleeping(db: SupabaseClient, keptId: string, actorId: string | null = null): Promise<string | null> {
  try {
    for (const s of await sleepingBehind(db, keptId)) {
      const r = await purgeAthlete(db, s, actorId);
      if (!r.ok || r.failed.length) return `second account: ${r.error ?? r.failed.join('; ')}`;
    }
    return null;
  } catch (err) {
    return `second account: not read (${(err as { code?: string } | null)?.code ?? 'no code'})`;
  }
}

/** The address a Strava sign-in creates for this athlete (migration 084), or null. */
export function stravaLoginEmail(stravaAthleteId: number | null | undefined): string | null {
  return stravaAthleteId ? `strava_${stravaAthleteId}@strava.madregot.local` : null;
}

/**
 * Delete the Supabase auth users with these addresses (case-insensitive). Shared by the admin
 * purge and the member's own account deletion (api/account/delete) so both remove the login the
 * same way. Pages through at most 20 000 users. Never throws.
 * `ids`: the ones that were deleted.
 */
export async function deleteAuthUsersByEmail(db: SupabaseClient, addresses: Array<string | null | undefined>): Promise<{ deleted: number; ids: string[]; error?: string }> {
  const emails = new Set(addresses.filter((e): e is string => !!e).map((e) => e.toLowerCase()));
  let deleted = 0;
  const ids: string[] = [];
  const errors: string[] = [];
  try {
    for (let page = 1; page <= 20 && emails.size; page++) {
      const { data, error: listError } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      if (listError) return { deleted, ids, error: `listUsers: ${listError.message}` };
      const users = data?.users ?? [];
      for (const u of users) {
        if (u.email && emails.has(u.email.toLowerCase())) {
          const r = await db.auth.admin.deleteUser(u.id);
          if (!r.error) { deleted++; ids.push(u.id); emails.delete(u.email.toLowerCase()); }
          else errors.push(`deleteUser ${u.id}: ${r.error.message}`); // a login left alive is a failure, not a skip
        }
      }
      if (users.length < 1000) break;
    }
  } catch (e) { return { deleted, ids, error: (e as Error).message }; }
  return errors.length ? { deleted, ids, error: errors.join('; ') } : { deleted, ids };
}
