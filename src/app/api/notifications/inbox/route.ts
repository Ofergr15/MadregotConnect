import { NextResponse } from 'next/server';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { createServerClient } from '@/lib/supabase/server';
import {
  UUID_RE,
  shapeInboxItem,
  clearMutedUnread,
  clubPostItems,
  isPlaceholderRow,
  aggregate,
  rowActionTargets,
  applyRowActions,
  rsvpKey,
  type RawItem,
} from '@/lib/notifications/inbox';
import { likedActivityIds } from '@/lib/feed/likes';
import { localeFromPrefs } from '@/lib/notifications/locale';
import { readCutoff, isMissingColumn } from '@/lib/notifications/seen';
import { isStaffRole, mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { groupChatKindOptions } from '@/lib/group-chat/notif-kind';
import { applyReadState, readStateIfOn, unreadCounts } from '@/lib/notifications/read-sync';

export const dynamic = 'force-dynamic';

const INBOX_WINDOW = 150;
const CLUB_POSTS_DAYS = 7;

/**
 * Resolve the interactive rows' own state — kudos already given, RSVP already
 * answered — in two queries for the whole page instead of one request per row
 * from the browser (see the row-actions section of lib/notifications/inbox.ts
 * for what that used to cost).
 *
 * Failures are swallowed on purpose: a lookup that didn't land leaves those
 * fields absent, and the row falls back to loading itself. Slow beats wrong,
 * and beats a 500 on a page whose actual content is already in hand.
 */
async function withRowActions(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  items: RawItem[],
): Promise<RawItem[]> {
  const { activityIds, weekStarts, promptActivityIds } = rowActionTargets(items);
  if (activityIds.length === 0 && weekStarts.length === 0 && promptActivityIds.length === 0) return items;

  const [kudosGiven, rsvps, feedback] = await Promise.all([
    // Kudos live in `feed_likes`, keyed by feed item — this resolves them back
    // to the activity ids the inbox rows are keyed on.
    activityIds.length ? likedActivityIds(supabase, athleteId, activityIds) : null,
    weekStarts.length
      ? supabase
          .from('workout_attendance')
          .select('week_start_date, day_of_week, attending')
          .eq('athlete_id', athleteId)
          .in('week_start_date', weekStarts)
          .returns<{ week_start_date: string; day_of_week: number; attending: boolean }[]>()
      : null,
    // "Answered" exactly as GET /api/workout-feedback decides it: this athlete has a
    // workout_feedback row for that garmin_activity_id. Scoped to the inbox owner
    // only, so nothing about anyone else's feedback enters the response.
    promptActivityIds.length
      ? Promise.resolve(
          supabase
            .from('workout_feedback')
            .select('garmin_activity_id')
            .eq('athlete_id', athleteId)
            .in('garmin_activity_id', promptActivityIds.map(Number))
            .returns<{ garmin_activity_id: number | string }[]>(),
        ).catch(() => null)
      : null,
  ]);

  let answeredIds: Set<string> | null = null;
  if (feedback && !feedback.error) {
    answeredIds = new Set((feedback.data || []).map((r) => String(r.garmin_activity_id)));
  }

  let rsvpByKey: Map<string, boolean> | null = null;
  if (rsvps && !rsvps.error) {
    rsvpByKey = new Map(
      (rsvps.data || []).map((r) => [rsvpKey(r.week_start_date, Number(r.day_of_week)), !!r.attending]),
    );
  }

  return applyRowActions(items, { kudosGiven, rsvpByKey, answeredIds });
}

type ClubPost = { id: string; body: string | null; occurred_at: string; group_id: string | null };

/** How many of the caller's club posts the club tab shows. */
const CLUB_POSTS_CAP = 20;
/**
 * How many rows the early, group-blind read takes. The cap of 20 used to apply to this read
 * and the group filter after it, so a week where other groups posted 20 times left a member
 * with none of their own group's posts. Reading wider and capping AFTER the filter fixes it;
 * when even this many come back (truncated), a second read filtered by the caller's group in
 * SQL fills the gap, so the answer is exact either way.
 */
const CLUB_POSTS_SCAN = 100;

type ClubPostsRead = { rows: ClubPost[]; truncated: boolean } | null;

function clubPostsQuery(supabase: ReturnType<typeof createServerClient>, limit: number, groupId?: string | null) {
  const weekAgo = new Date(Date.now() - CLUB_POSTS_DAYS * 86_400_000).toISOString();
  let q = supabase
    .from('feed_items')
    .select('id, body, occurred_at, group_id')
    .eq('type', 'announcement')
    .is('deleted_at', null)
    .gte('occurred_at', weekAgo);
  if (groupId !== undefined) q = groupId ? q.or(`group_id.is.null,group_id.eq.${groupId}`) : q.is('group_id', null);
  return q.order('occurred_at', { ascending: false }).limit(limit);
}

/**
 * The week's club posts (feed announcements). Depends on nothing per-athlete — the
 * group filter is applied in mergeClubPosts — so GET starts it right after the
 * auth gate, alongside the athlete and notification reads, instead of as a third
 * round trip after them. Never rejects: fail open, the inbox without the club's
 * posts is still the inbox.
 */
function fetchClubPosts(supabase: ReturnType<typeof createServerClient>): Promise<ClubPostsRead> {
  return Promise.resolve(clubPostsQuery(supabase, CLUB_POSTS_SCAN)).then(
    ({ data, error }) => (error || !data ? null : { rows: data as ClubPost[], truncated: data.length >= CLUB_POSTS_SCAN }),
    () => null,
  );
}

/**
 * The caller's posts: club-wide or their own group, newest first, capped AFTER the filter.
 * Only when the wide read was truncated and left fewer than the cap does it read again,
 * filtered by group in SQL. That re-read fails open to what the wide read had.
 */
async function callerClubPosts(supabase: ReturnType<typeof createServerClient>, read: ClubPostsRead, groupId: string | null): Promise<ClubPost[] | null> {
  if (!read) return null;
  const mine = read.rows.filter((p) => !p.group_id || p.group_id === groupId);
  if (!read.truncated || mine.length >= CLUB_POSTS_CAP) return mine.slice(0, CLUB_POSTS_CAP);
  try {
    const { data, error } = await clubPostsQuery(supabase, CLUB_POSTS_CAP, groupId ?? null);
    if (!error && data) return data as ClubPost[];
  } catch { /* fail open */ }
  return mine.slice(0, CLUB_POSTS_CAP);
}

/** The club posts merged in by time — the club tab's other half. */
function mergeClubPosts(mine: ClubPost[] | null, since: string, items: RawItem[]): RawItem[] {
  if (!mine) return items;
  const pushed = new Set(items.filter((i) => i.toAll).map((i) => i.title.trim()));
  return [...items, ...clubPostItems(mine, since, pushed)].sort((x, y) => (y.sentAt || '').localeCompare(x.sentAt || ''));
}

// GET /api/notifications/inbox?athleteId=… → { items[], unread }
// The athlete's notification history: sent notifications targeting them (all /
// their group / them), newest first, each flagged read/unread against
// last_seen_at. Mirrors unreadCountForAthlete's rules — audience, ledger
// exclusion, and (since 2026-09-09) the muted-category rule, so the dots here
// and the number on the bell mean the same thing.
// Internal ledger rows (idempotency sentinels stashed with a #ledger: url) are
// excluded — they aren't member-facing messages.
//
// The `unread` total is over the AGGREGATED items, so a merged burst of five
// kudos counts once here and five times in the badge. That is the one remaining
// difference and it is intentional — the badge counts notifications, this counts
// rows the athlete would see. Nothing renders this number today (the bells both
// read /api/notifications/unread); it exists for callers that already have the
// page in hand.
export async function GET(request: Request) {
  try {
    const athleteId = new URL(request.url).searchParams.get('athleteId');
    if (!athleteId || !UUID_RE.test(athleteId)) return NextResponse.json({ items: [], unread: 0 });

    // Own athlete, staff, or super-user — resolved from the verified session.
    // The identity used to come from `x-user-email`, so any athleteId plus a
    // forged header returned that athlete's full notification history,
    // including private one-on-one messages.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayActFor(caller, athleteId)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const supabase = createServerClient();
    // Started now, awaited below: independent of the two reads in between.
    const clubPostsRead = fetchClubPosts(supabase);
    clubPostsRead.catch(() => {});
    // S2: group chat as its own channel (club switch, off = the old rule). Never rejects.
    const groupChatOpts = groupChatKindOptions(supabase);
    // Who the caller may see, and the read-sync state (a flag, then its row): both depend only on
    // the caller, so they start here with the rest instead of after the rows (R22 G2: they were
    // four more sequential round trips at the end of every inbox open). Awaited where they were.
    const visRead = callerVisibility(supabase, caller);
    visRead.catch(() => {});
    const readStateRead = readStateIfOn(supabase, athleteId);

    // `role` for the mute rule below — see countsTowardBadge in push.ts. notifications_seen_at
    // is migration 213; before it is pasted, the select without it (old cutoff).
    let { data: a, error: athleteError } = await supabase
      .from('athletes')
      .select('group_id, role, is_academy, last_seen_at, notifications_seen_at, created_at, notification_prefs')
      .eq('id', athleteId)
      .maybeSingle<Record<string, any>>();
    if (isMissingColumn(athleteError)) {
      ({ data: a, error: athleteError } = await supabase
        .from('athletes')
        .select('group_id, role, is_academy, last_seen_at, notification_prefs')
        .eq('id', athleteId)
        .maybeSingle<Record<string, any>>());
    }
    if (athleteError) throw athleteError;
    if (!a) return NextResponse.json({ items: [], unread: 0 });

    const orClause = [
      'audience_type.eq.all',
      a.group_id ? `and(audience_type.eq.group,audience_id.eq.${a.group_id})` : null,
      a.is_academy ? 'audience_type.eq.academy' : null,
      `and(audience_type.eq.athlete,audience_id.eq.${athleteId})`,
    ].filter(Boolean).join(',');

    // Ledger rows (idempotency sentinels, url LIKE '#ledger:%') must be
    // excluded HERE, before .limit(50) — not just in the JS filter below.
    // An active athlete can accumulate more than 50 ledger rows over time
    // (post-workout-prompt dedup, RSVP-reminder dedup, etc.), which used to
    // consume the entire page and hide every real notification behind them.
    // 150, not 50: the page folds each day's "X finished a run" into one row
    // (lib/notifications/history foldRuns), and at ~30 of those a day a 50-row
    // window was under two days of history (Eyal, 2026-10-11).
    let { data, error } = await supabase
      .from('scheduled_notifications')
      .select('id, kind, title_he, body_he, url, last_sent_at, audience_type, actor_athlete_id, actor:actor_athlete_id ( name, avatar_url )')
      .eq('status', 'sent')
      .or(orClause)
      .not('url', 'like', '#ledger:%')
      .order('last_sent_at', { ascending: false })
      .limit(INBOX_WINDOW)
      .returns<Record<string, any>[]>();
    if (error?.code === '42703' || error?.code === 'PGRST200') {
      // actor_athlete_id not migrated yet — degrade to the pre-071 shape.
      ({ data, error } = await supabase
        .from('scheduled_notifications')
        .select('id, kind, title_he, body_he, url, last_sent_at, audience_type')
        .eq('status', 'sent')
        .or(orClause)
        .not('url', 'like', '#ledger:%')
        .order('last_sent_at', { ascending: false })
        .limit(INBOX_WINDOW)
        .returns<Record<string, any>[]>());
    }
    if (error) throw error;

    // App Review (01.12): a test-account caller's inbox is its own one-to-one rows only, from no
    // actor or one in its demo group. Club-wide/group/academy broadcasts and club posts name real
    // members ("X finished a run", a birthday), so they stay out.
    const vis = await visRead;
    if (vis.scope) {
      data = (data || []).filter((r: Record<string, unknown>) => r.audience_type === 'athlete' && (!r.actor_athlete_id || vis.sees(String(r.actor_athlete_id))));
    }

    const since = readCutoff(a);
    const rawItems = clearMutedUnread(
      (data || [])
        // Drop internal idempotency-ledger rows (not real member messages).
        .filter((r: any) => !String(r.url || '').startsWith('#ledger:') && !isPlaceholderRow(r))
        .map((r: any) => shapeInboxItem(r, since, { isStaff: isStaffRole(a.role), isAcademy: !!a.is_academy })),
      a.notification_prefs as Record<string, boolean> | null,
      isStaffRole(a.role),
      a.role,
      await groupChatOpts,
    );
    // Merged bursts are composed here rather than at send time, so they need
    // the athlete's notification language too.
    const aggregated = aggregate(rawItems, localeFromPrefs(a.notification_prefs));
    // After aggregate(), so a merged burst is asked about once rather than per
    // row it swallowed.
    const withPosts = vis.scope ? aggregated : mergeClubPosts(await callerClubPosts(supabase, await clubPostsRead, a.group_id ?? null), since, aggregated);
    let items = await withRowActions(supabase, athleteId, withPosts);

    // notif_read_sync (owner 13.12 F3, off = no read, the answer as before): "mark all as read" from any
    // device — each inbox's last-seen (migration 417) turns the rows it covers read. Only unread → read.
    const readState = await readStateRead;
    if (readState) items = applyReadState(items, readState);

    return NextResponse.json({ items, unread: items.filter((i) => i.unread).length, ...(readState ? { unreadByInbox: unreadCounts(items) } : {}) });
  } catch (err: unknown) {
    // The real error goes to the log only: a PostgrestError's text names columns,
    // filters and ids (T111).
    console.error('GET /api/notifications/inbox error:', err);
    return NextResponse.json({ error: 'Failed to load notifications', code: 'internal', items: [], unread: 0 }, { status: 500 });
  }
}
