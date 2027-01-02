import { COVER_ROW, isCoverRow } from '@/lib/academy/coach-cover';
import { audienceTrack } from '@/lib/academy/track-audience';
import { markedTracks, trackMemberIds } from '@/lib/academy/track-audience-server';
import type { AcademyTrack } from '@/lib/academy/online';
import { onlineApart } from '@/lib/academy/online-apart';
import { PeopleNotRead } from '@/lib/notifications/people-not-read';
import { readAllRows } from '@/lib/supabase/paginate';
import { byParts, inChunks } from '@/lib/supabase/by-parts';
import { randomUUID } from 'crypto';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import { logRetry, withRetry } from '@/lib/http/retry';
import { readCutoff, isMissingColumn } from '@/lib/notifications/seen';
import { isTestAccount } from '@/lib/athletes/test-accounts';
import { sameWorldRecipients } from '@/lib/youth/world';
import { isClosedRow } from '@/lib/auth/closed-row';
import { isPendingActor } from '@/lib/auth/pending-athletes';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import * as webpush from 'web-push';   // 4.x is ESM with named exports only (no default)
import { msUntilQuietEnds, quietDecision, readQuietHours, HELD_KINDS, QUIET_DEFERRED_KIND } from '@/lib/notifications/quiet-hours';
import { SHOE_ALERT_KIND, shoesHiddenFor } from '@/lib/notifications/shoe-alerts';
import { DEFERRED_SOURCE_PREFIX, quietHoldOn } from '@/lib/notifications/quiet-deferred';
import { pushNeutralTextOn } from '@/lib/notifications/neutral-push';
export { QUIET_DEFERRED_KIND };
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID, isStaffRole } from '@/lib/constants';
import { streamUnreadForAthlete, streamUnreadForAthletes } from './stream/unread';
import { kudosScope, rsvpScope, signActionToken } from '@/lib/auth/action-token';
import { CLUB_ACCOUNT_ROLE, KIND_CATEGORY, isKindMuted, isLedgerRow, isPushCategoryMuted, readTeammateRuns, TEAMMATE_RUNS_CATEGORY, type PushCategory } from '@/lib/notifications/prefs';
import {
  DEFAULT_NOTIFICATION_LOCALE,
  localeFromPrefs,
  type NotificationLocale,
} from '@/lib/notifications/locale';
import { KUDOS_ACTION_LABEL, teammateActivityCopy } from '@/lib/notifications/copy';
import { apnsConfig, buildApnsPayload, sendApns } from '@/lib/apns';
import { duplicateInstalls, siblingGhosts, websiteBesideIphoneApp, type SubDevice, type SubHealth } from '@/lib/push-ghosts';
import { isDevSurface } from '@/lib/dev-api-allowlist';
import { DRY_RUN_MARK, isDeadStatus, pushDryRunTransport } from '@/lib/push-dry-run';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import type { Tells } from '@/lib/plan-builder/told-marks';
import { heldAs, holdParts, isApproved, withSendName, type HeldPart } from '@/lib/notifications/send-approval';
import type { Still } from '@/lib/notifications/send-approval-still';

/**
 * Given the maintenance allowlist (lowercased emails) and the athlete rows for
 * the current subscriptions' recipients, returns the set of athlete ids
 * allowed through. Pure — the DB round trips live in filterForMaintenance
 * below, which is what callers actually use.
 */
export function computeMaintenanceAllowedIds(
  allowEmails: Set<string>,
  athleteRows: Array<{ id: string; email: string | null }>,
): Set<string> {
  return new Set(
    athleteRows
      .filter((a) => allowEmails.has((a.email || '').toLowerCase()))
      .map((a) => a.id),
  );
}

/**
 * When maintenance mode is ON, only athletes whose email is on the saved
 * maintenance allowlist (or an approver) may receive push. Returns the subs
 * unchanged when maintenance is off. Fails OPEN (returns all) on error.
 */
export async function filterForMaintenance<T extends { athlete_id: string }>(subs: T[]): Promise<T[]> {
  try {
    const supabase = createServerClient();
    const { data } = await supabase.from('app_settings').select('key, value').in('key', ['maintenance_mode', 'maintenance_allow']);
    const map = Object.fromEntries((data || []).map((r: { key: string; value: string }) => [r.key, r.value]));
    if (map['maintenance_mode'] !== 'on') return subs;
    // Allowlist controls everyone during maintenance (approvers are not auto-exempt).
    const allowEmails = new Set(
      String(map['maintenance_allow'] || '').split(',').map(e => e.toLowerCase().trim()).filter(Boolean),
    );
    const ids = [...new Set(subs.map(s => s.athlete_id).filter(Boolean))];
    const allowedIds = new Set(await byParts(ids, async (part) => {
      try {
        const { data: aths } = await supabase.from('athletes').select('id, email').in('id', part);
        return [...computeMaintenanceAllowedIds(allowEmails, (aths || []) as Array<{ id: string; email: string | null }>)];
      } catch {
        return part; // fail open
      }
    }));
    return subs.filter(s => allowedIds.has(s.athlete_id));
  } catch {
    return subs; // fail open
  }
}

let configured = false;
function ensureConfigured(): boolean {
  if (configured) return true;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return false;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@madregot.club', pub, priv);
  configured = true;
  return true;
}

// Toggleable notification categories (per-user prefs). A payload's category lets
// sendPushToSubscriptions drop athletes who muted it. Omit category → always sent
// (e.g. critical/admin messages that shouldn't be silenceable).
//
// Aliased to the prefs module's own union rather than restated: this file used to
// keep a hand-written copy of the seven names, which is one edit away from a
// category that the send path silently ignores because it isn't in the local
// list. There is now exactly one place to add one.
// `group_chat` (S2, flag group_chat_notif_kind) is a push category without being in CATEGORIES —
// see prefs.ts GROUP_CHAT_CATEGORY for why.
export type NotificationCategory = PushCategory;

/** Which kind of push a log line is about: its kind and the first word of its tag. The title can name a person. */
const pushWord = (p: Pick<PushPayload, 'kind' | 'category' | 'tag'>): string =>
  [p.kind ?? p.category, /^[a-z]+(?![a-z0-9])/i.exec(p.tag ?? '')?.[0]].filter(Boolean).join('/') || 'no kind';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  badge?: number; // app-icon badge count (iOS 16.4+ installed PWA). Defaults to 1.
  category?: NotificationCategory; // which pref governs this push (unset = always send)
  /** S21: a second category this push also counts as. It is dropped only for whoever muted both. */
  orCategory?: NotificationCategory;
  /**
   * Small square avatar/photo shown next to the notification (e.g. a coach's
   * profile photo), matching how Strava shows a relevant image per notification
   * instead of just the app icon. Falls back to the app icon in sw.ts when unset
   * — optional so every existing call site keeps working unchanged.
   */
  icon?: string;
  /** Larger banner image shown inside an expanded notification. Optional, rarely set today. */
  image?: string;
  /**
   * When true, re-alerts (sound/vibration) even though this delivery reuses an
   * existing `tag` and therefore replaces a notification already on screen —
   * for cases like a recurring reminder where the replacement should still
   * ping the user, not just silently swap the old card's content.
   */
  renotify?: boolean;
  /**
   * OS-level action buttons on the notification itself (Chrome/Android +
   * desktop; iOS/WebKit doesn't support the Notification actions API and
   * silently ignores this — the in-app inbox is the fallback for those
   * platforms). `action` must match a case sw.ts's notificationclick handles.
   */
  actions?: Array<{ action: string; title: string }>;
  /** Context for the SW's 'rsvp_yes'/'rsvp_no' action handlers. */
  rsvp?: { weekStart: string; day: number };
  /** Context for the SW's 'kudos' action handler. */
  kudosActivityId?: string;
  /** What kind of push this is, for its delivery rows (lib/push-deliveries); notifyAthlete fills it. */
  kind?: string;
  /** Set by the quiet-hours re-send so it isn't deferred a second time. */
  deferred?: boolean;
  /** SC-2: the kind quiet hours judge when `kind` is unset (a push whose APNs kind must stay its category, e.g. the
   *  training_before reminders) — never sent to APNs; `kind` wins when both are set. */
  quietKind?: string;
  /** Who the push is about (a pain alert's runner). Kept on a quiet-hours deferral so the
   *  re-send can re-check eligibility (lib/notifications/quiet-deferred.ts). */
  actorAthleteId?: string | null;
  /** S21: inside the receiver's quiet hours this one is held to their end, not dropped (a pain in `feedback_alert`,
   *  lib/feedback/pain-alert-management.ts). Its value is the runner it is about, for the check at the re-send. Not
   *  `actorAthleteId`: that one also asks whether the actor may notify anybody. */
  holdOverQuiet?: string;
  /** Item 142, `send_approval` only: which question this is. The phone puts the approve and stop buttons on it (lib/apns.ts). */
  approval?: { id: string; version: string };
}

// The scope an action button on this payload is allowed to act within, or null
// when the payload has no buttons that hit the API. Derived from the payload
// rather than passed in, so a caller can't accidentally mint a wider token than
// the notification it's attached to.
//
// Exported for the test that pins this to the scope each route recomputes on the
// way back in: if the two ever disagree the button fails with a perfectly valid
// token, which is the one failure mode neither side can catch alone.
export function actionScopeFor(payload: PushPayload): string | null {
  if (payload.rsvp) return rsvpScope(payload.rsvp.weekStart, payload.rsvp.day);
  if (payload.kudosActivityId) return kudosScope(payload.kudosActivityId);
  return null;
}

/**
 * A device to push to. Web-push rows come from `push_subscriptions`; a native iOS
 * device (an `athlete_devices` row with an APNs token) rides the same pipeline with
 * `apns_token` set and `id` = the athlete_devices id, so every filter below
 * (maintenance, category, quiet hours, blocked) applies to it unchanged.
 */
type SubRow = { id: string; endpoint: string; p256dh: string; auth: string; athlete_id: string; apns_token?: string };

export type DeliveryRow = { nid: string; athlete_id: string | null; subscription_id: string | null; kind: string | null; title: string; accepted: boolean; error: string | null };
/**
 * One row per push per device (migration 171, lib/push-deliveries). Best effort: a missing
 * table (171 not pasted) or a failed write never touches the send itself.
 */
export async function recordDeliveries(rows: DeliveryRow[]): Promise<void> {
  if (!rows.length) return;
  try {
    await createServerClient().from('push_deliveries').insert(rows);
  } catch (err) { noteSwallowed('push.recordDeliveries', err); /* the delivery log is evidence, never a reason to fail a push */ }
}

type PrefsRow = { id: string; role?: string | null; notification_prefs?: Record<string, boolean> | null };

/**
 * Given athlete rows (id + role + their saved notification_prefs) and a
 * category, returns the set of athlete ids for whom it is muted. An explicit
 * `false` always mutes; an absent key falls back to that reader's baseline,
 * which is receive-everything for an athlete but social-quiet for staff (see
 * STAFF_QUIET_CATEGORIES). Pure — filterByCategory below does the DB fetch.
 */
export function computeMutedAthleteIds(
  athleteRows: Array<PrefsRow>,
  category: NotificationCategory,
): Set<string> {
  const muted = new Set<string>();
  // One rule with the badge and the inbox (prefs.ts isPushCategoryMuted): club account, explicit
  // false, else the reader's baseline — and `group_chat` inherits `teammates` while unset.
  for (const a of athleteRows) {
    if (isPushCategoryMuted(category, a.notification_prefs, isStaffRole(a.role), a.role)) muted.add(a.id);
  }
  return muted;
}

/**
 * Drop subscriptions whose athlete has muted this notification category. A
 * missing prefs column or missing athlete row = opted IN, and a missing key
 * resolves to the reader's baseline. Fails OPEN (returns subs unchanged) on any
 * error.
 *
 * `role` is selected alongside the prefs because the baseline for an untouched
 * category now depends on it — without it every existing coach, none of whom
 * has ever opened the notification settings, would keep receiving the social
 * firehose this change exists to quiet.
 */
export async function filterByCategory<T extends { athlete_id: string }>(subs: T[], category?: NotificationCategory, orCategory?: NotificationCategory): Promise<T[]> {
  if (!category || subs.length === 0) return subs;
  try {
    const supabase = createServerClient();
    const ids = [...new Set(subs.map(s => s.athlete_id).filter(Boolean))];
    const muted = new Set(await byParts(ids, async (part) => {
      try {
        const { data, error } = await supabase.from('athletes').select('id, role, notification_prefs').in('id', part);
        if (error) return []; // column not migrated yet → everyone opted in
        const off = [...computeMutedAthleteIds((data || []) as Array<PrefsRow>, category)];
        if (!orCategory || off.length === 0) return off;
        const other = computeMutedAthleteIds((data || []) as Array<PrefsRow>, orCategory);
        return off.filter((id) => other.has(id));
      } catch {
        return []; // fail open
      }
    }));
    if (muted.size === 0) return subs;
    return subs.filter(s => !muted.has(s.athlete_id));
  } catch {
    return subs; // fail open
  }
}

/**
 * Per-athlete unread count = notifications sent to this athlete since they last
 * opened the app (athletes.last_seen_at, updated by /api/auth/me on open). This
 * makes the app-icon badge behave like a normal app: it climbs with each new
 * notification and resets when the athlete opens the app. Returns a map
 * athlete_id -> unread count (already including the notification being sent now).
 */
// Was N athletes x 2 sequential DB round trips (one per athlete via
// unreadCountForAthlete) — invisible at a handful of test subscribers, but a
// real bottleneck (and connection-pool risk) once a broadcast reaches 100+
// real athletes. Batched to exactly 2 queries total regardless of audience
// size: one for every recipient's group_id/last_seen_at, one for every
// recently-sent notification, then the per-athlete match happens in memory.
/**
 * Does this sent notification count toward this athlete's unread total? True
 * when it was sent after `since` AND targets them — broadcast to everyone, to
 * their group specifically, to the academy when they are in it, or to them by id. Pure — the single audience-
 * matching rule shared by the badge count and the inbox history, so a bug
 * here can't silently leak a group's notifications to the wrong group (or
 * hide real ones) in just one of the two call sites.
 */
export function matchesAudience(
  notif: { audience_type: string; audience_id: string | null; last_sent_at: string },
  athlete: { group_id: string | null; is_academy?: boolean | null; track?: AcademyTrack | null },
  athleteId: string,
  since: string,
): boolean {
  if (notif.last_sent_at <= since) return false;
  return (
    notif.audience_type === 'all' ||
    (notif.audience_type === 'group' && notif.audience_id === athlete.group_id) ||
    (notif.audience_type === 'academy' && athlete.is_academy === true) ||
    (!!athlete.track && athlete.is_academy === true && audienceTrack(notif.audience_type) === athlete.track) ||
    (notif.audience_type === 'athlete' && notif.audience_id === athleteId)
  );
}

/**
 * Kinds whose unread state belongs to Stream, not to this table.
 *
 * A row is still written for these — the inbox is history, and a message must stay
 * findable after its notification is dismissed — but it must NOT be counted, because
 * the same message is already counted by `streamUnreadForAthlete`. Counting both
 * would double every academy message on the badge.
 *
 * Stream wins the tie for a reason: it knows when the message was actually READ, on
 * whichever device read it, and this table only knows when it was sent.
 */
export const STREAM_OWNED_KINDS: readonly string[] = ['academy_message', 'academy_feedback', 'group_chat_message', 'group_chat_mention'];

/**
 * Does this row count toward the app-icon badge for this athlete? Five rules,
 * in one place because the badge and the inbox history must agree — they
 * didn't, and every way they disagreed made the badge too high:
 *
 *  1. Ledger sentinels are bookkeeping, not messages (the inbox already hid
 *     them, so the badge counted rows the athlete could never open or clear).
 *  2. It has to target them — the pre-existing audience rule.
 *  3. A muted category doesn't count. Turning a toggle off stopped the push
 *     but not the badge, so the number climbed for notifications that were
 *     deliberately never delivered.
 *  4. A message that lives in a Stream channel is counted by Stream instead —
 *     see STREAM_OWNED_KINDS.
 *  5. A shoe alert doesn't count while the shoes are hidden for them: the site's lists leave it out
 *     (withoutShoeAlerts). App 46.25 still lists it, and there the icon counts one less than the list.
 *
 * Pure, so all five rules are testable without a DB.
 */
export function countsTowardBadge(
  notif: { kind: string; url?: string | null; audience_type: string; audience_id: string | null; last_sent_at: string; created_by?: string | null },
  athlete: { group_id: string | null; role?: string | null; is_academy?: boolean | null; track?: AcademyTrack | null },
  athleteId: string,
  since: string,
  prefs?: Record<string, boolean> | null,
  shoesHidden = false,
): boolean {
  if (isLedgerRow(notif.url)) return false;
  if (shoesHidden && notif.kind === SHOE_ALERT_KIND) return false;
  if (STREAM_OWNED_KINDS.includes(notif.kind)) return false;
  if (!matchesAudience(notif, athlete, athleteId, since)) return false;
  // Staffness comes off the athlete row the caller already loaded for the
  // audience rule, so rule 3 agrees with filterByCategory on the send path even
  // for a reader who has never saved a single preference.
  return !isKindMuted(notif.kind, prefs, isStaffRole(athlete.role), athlete.role);
}

/**
 * Each athlete's saved notification_prefs, for the badge counters. Isolated
 * into its own query (rather than widening the callers' athlete selects) so an
 * unmigrated column can only cost the mute rule — it can't take the whole
 * count down with it. Fails OPEN: no prefs = nothing muted = count everything,
 * matching filterByCategory on the send path.
 */
async function prefsByAthlete(athleteIds: string[], supabase = createServerClient()): Promise<Map<string, Record<string, boolean>>> {
  const byId = new Map<string, Record<string, boolean>>();
  if (athleteIds.length === 0) return byId;
  const rows = await byParts(athleteIds, async (part) => {
    try {
      const { data, error } = await supabase.from('athletes').select('id, notification_prefs').in('id', part);
      if (error) noteSwallowed('push.prefsByAthlete', error);
      return (error ? [] : data || []) as Array<{ id: string; notification_prefs?: Record<string, boolean> | null }>;
    } catch (err) { noteSwallowed('push.prefsByAthlete', err); return []; /* fail open */ }
  });
  for (const a of rows) if (a.notification_prefs) byId.set(a.id, a.notification_prefs);
  return byId;
}

/**
 * Each athlete's chosen notification language, defaulting to Hebrew for anyone
 * who never picked one.
 *
 * Same query shape as prefsByAthlete, and for the same reason: it reads the one
 * JSONB column, so an unmigrated or unreadable column costs the language and
 * nothing else. Fails to the default rather than throwing — a Hebrew
 * notification is a far better outcome than no notification.
 */
export async function localesForAthletes(athleteIds: string[]): Promise<Map<string, NotificationLocale>> {
  const byId = new Map<string, NotificationLocale>();
  if (athleteIds.length === 0) return byId;
  const rows = await byParts(athleteIds, async (part) => {
    try {
      const { data, error } = await createServerClient().from('athletes').select('id, notification_prefs').in('id', part);
      if (error) noteSwallowed('push.localesForAthletes', error);
      return (error ? [] : data || []) as Array<{ id: string; notification_prefs?: Record<string, unknown> | null }>;
    } catch (err) { noteSwallowed('push.localesForAthletes', err); return []; /* fail open — callers treat a missing entry as the default */ }
  });
  for (const a of rows) byId.set(a.id, localeFromPrefs(a.notification_prefs));
  return byId;
}

/**
 * One athlete's chosen notification language.
 *
 * The single-recipient counterpart to localesForAthletes, for the many senders
 * that notify exactly one person (a kudos, a coach reply, an approval). Those
 * can't use sendPushLocalized — there is nothing to group — so they resolve the
 * locale first and then build their strings, which also keeps the chosen
 * language visible at the call site rather than buried in a callback.
 *
 * Costs one small query. Falls back to the default rather than throwing, for the
 * same reason as everything else on this path: a Hebrew notification beats none.
 */
export async function notificationLocaleFor(athleteId: string): Promise<NotificationLocale> {
  const locales = await localesForAthletes([athleteId]);
  return locales.get(athleteId) ?? DEFAULT_NOTIFICATION_LOCALE;
}

/**
 * Send one push whose wording follows each recipient's own language setting.
 *
 * sendPushDetailed takes a single payload for many subscriptions, which is
 * right for everything except the words in it. Rather than thread a locale
 * through that function (and every one of its ~25 call sites), this groups the
 * subscriptions by their athlete's language and sends one payload per group,
 * merging the results so callers still get a single {sent, byAthlete}.
 *
 * A club where everyone shares one language — which is today's reality — costs
 * exactly one extra query and makes exactly one sendPushDetailed call, because
 * empty groups are never sent.
 */
export async function sendPushLocalized(
  subs: SubRow[],
  build: (locale: NotificationLocale) => PushPayload,
  onStart?: () => void,
): Promise<{ sent: number; byAthlete: Record<string, number> }> {
  if (subs.length === 0) return { sent: 0, byAthlete: {} };
  const locales = await localesForAthletes([...new Set(subs.map((s) => s.athlete_id).filter(Boolean))]);

  const groups = new Map<NotificationLocale, SubRow[]>();
  for (const s of subs) {
    const locale = locales.get(s.athlete_id) ?? DEFAULT_NOTIFICATION_LOCALE;
    const group = groups.get(locale);
    if (group) group.push(s);
    else groups.set(locale, [s]);
  }

  let sent = 0;
  const byAthlete: Record<string, number> = {};
  // Sequential on purpose: each sendPushDetailed already fans out over its own
  // group in parallel, and there are at most two groups. Running them
  // concurrently would double the burst of maintenance/category/badge queries
  // for no measurable win.
  for (const [locale, group] of groups) {
    const result = await sendPushDetailed(group, build(locale), onStart);
    sent += result.sent;
    for (const [athleteId, n] of Object.entries(result.byAthlete)) {
      byAthlete[athleteId] = (byAthlete[athleteId] || 0) + n;
    }
  }
  return { sent, byAthlete };
}

/** The marked track, onto these rows: read only when something was sent to one track. Not read = such a message is not counted. */
async function addTracks(db: ReturnType<typeof createServerClient>, people: Array<{ id: string; track?: AcademyTrack | null }>, sent: Array<{ audience_type: string }>): Promise<void> {
  if (!sent.some((n) => audienceTrack(n.audience_type))) return;
  try {
    const tracks = await markedTracks(db, people.map((p) => p.id));
    for (const p of people) p.track = tracks.get(p.id) ?? null;
  } catch (err) { noteSwallowed('push.badgeTracks', err); }
}

const BADGE_COLUMNS = 'kind, url, audience_type, audience_id, last_sent_at, created_by, actor_athlete_id';

type CoverMarked = { audience_id: string | null; created_by?: string | null; actor_athlete_id?: string | null; last_sent_at?: string | null };

/** Of these rows, those that came by a cover which is over: the list leaves them out by the same rule (withoutOverCovers). Reads nothing when there is none. */
async function overCoverRows(db: ReturnType<typeof createServerClient>, rows: CoverMarked[]): Promise<Set<unknown>> {
  const over = new Set<unknown>();
  const marked = rows.filter((r) => r.audience_id && isCoverRow(r));
  if (!marked.length) return over;
  const { withoutOverCovers } = await import('@/lib/academy/coach-cover-server');
  for (const id of new Set(marked.map((r) => r.audience_id as string))) {
    const mine = marked.filter((r) => r.audience_id === id);
    // Not read leaves them out, as in the list.
    const kept = new Set<unknown>(await withoutOverCovers(db, id, mine).catch(() => []));
    for (const r of mine) if (!kept.has(r)) over.add(r);
  }
  return over;
}

export async function computeUnreadCounts(athleteIds: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (athleteIds.length === 0) return counts;
  // Short: the push is claimed and waits for this, and a number that was not read is only a wrong number until the app opens.
  const supabase = createServerClient({ shortReads: true });

  // `role` for the mute rule — see countsTowardBadge. notifications_seen_at: migration 213 (read cutoff).
  type BadgeAthlete = { id: string; group_id: string | null; role: string | null; is_academy: boolean | null; last_seen_at: string | null; notifications_seen_at?: string | null; created_at?: string | null };
  // Whoever is in a part that was not read counts 1, below.
  const athletesData = await byParts(athleteIds, async (part) => {
    const { data, error } = await supabase
      .from('athletes')
      .select('id, group_id, role, is_academy, last_seen_at, notifications_seen_at, created_at')
      .in('id', part);
    if (!isMissingColumn(error)) return (data || []) as BadgeAthlete[];
    const old = await supabase.from('athletes').select('id, group_id, role, is_academy, last_seen_at').in('id', part);
    return (old.data || []) as BadgeAthlete[];
  });
  const athleteById = new Map(athletesData.map((a) => [a.id, a]));
  const prefsById = await prefsByAthlete(athleteIds, supabase);
  // Chat unread, in one batched call. The badge is one number to the person looking
  // at their home screen, so it has to include the thread — otherwise a trainee with
  // an unanswered question sees a clean icon.
  const streamById = await streamUnreadForAthletes(athleteIds);

  const earliestSince = athletesData.reduce(
    (min: string, a: BadgeAthlete) => {
      const since = readCutoff(a);
      return since < min ? since : min;
    },
    '9999-12-31',
  );
  // Everybody's rows since the one who has been away longest: more than one answer holds (1000), so page by page.
  const { data: recentNotifs } = await readAllRows((from, to) => supabase
    .from('scheduled_notifications')
    .select(BADGE_COLUMNS, from === 0 ? { count: 'exact' } : undefined)
    .eq('status', 'sent')
    .gt('last_sent_at', earliestSince)
    .order('id')
    .range(from, to));

  await addTracks(supabase, [...athleteById.values()], (recentNotifs || []) as Array<{ audience_type: string }>);

  // The shoes switch is read only when one of them has an unread shoe alert, once for all of them.
  const shoeRows = ((recentNotifs || []) as Array<{ kind: string; url: string | null; audience_type: string; audience_id: string | null; last_sent_at: string }>)
    .filter((n) => n.kind === SHOE_ALERT_KIND);
  const shoesHidden = await shoesHiddenFor(shoeRows.length === 0 ? [] : [...athleteById.values()]
    .filter((a) => shoeRows.some((n) => countsTowardBadge(n, a, a.id, readCutoff(a), prefsById.get(a.id)))));

  const over = await overCoverRows(supabase, (recentNotifs || []) as CoverMarked[]);
  for (const id of athleteIds) {
    const a = athleteById.get(id);
    if (!a) { counts[id] = 1; continue; }
    const since = readCutoff(a);
    const prefs = prefsById.get(id);
    let count = 0;
    for (const n of (recentNotifs || []) as Array<{ kind: string; url: string | null; audience_type: string; audience_id: string | null; last_sent_at: string }>) {
      if (!over.has(n) && countsTowardBadge(n, a, id, since, prefs, shoesHidden.has(id))) count++;
    }
    // +1 for the notification being delivered right now (send path). Only
    // reached for subscriptions that survived filterByCategory, so this
    // notification is by definition one the athlete hasn't muted.
    counts[id] = count + 1 + (streamById.get(id) ?? 0);
  }
  return counts;
}

/**
 * The athlete's current unread notification count = notifications targeting them
 * (all / their group / them) sent since their last app open (last_seen_at).
 * Used for the foreground badge self-heal. Exported for the badge-count route.
 */
export async function unreadCountForAthlete(athleteId: string): Promise<number> {
  const supabase = createServerClient();
  // The row, the prefs and the chat count do not depend on each other: one wave, then
  // the notifications read that needs the row (this runs on every screen's header).
  type SeenAthlete = { group_id: string | null; role: string | null; is_academy: boolean | null; last_seen_at: string | null; notifications_seen_at?: string | null; created_at?: string | null };
  const readRow = async () => {
    // `role` for the mute rule — see countsTowardBadge. notifications_seen_at: migration 213.
    const r = await supabase.from('athletes').select('group_id, role, is_academy, last_seen_at, notifications_seen_at, created_at')
      .eq('id', athleteId).maybeSingle<SeenAthlete>();
    if (!isMissingColumn(r.error)) return r;
    return supabase.from('athletes').select('group_id, role, is_academy, last_seen_at')
      .eq('id', athleteId).maybeSingle<SeenAthlete>();
  };
  const [{ data: a }, prefsMap, chat] = await Promise.all([
    readRow(),
    prefsByAthlete([athleteId]),
    streamUnreadForAthlete(athleteId).catch(() => 0),
  ]);
  if (!a) return 0;
  const since = readCutoff(a);
  const orClause = [
    'audience_type.eq.all',
    a.group_id ? `and(audience_type.eq.group,audience_id.eq.${a.group_id})` : null,
    a.is_academy ? 'audience_type.eq.academy' : null,
    a.is_academy ? 'audience_type.in.(academy_teams,academy_online)' : null,
    `and(audience_type.eq.athlete,audience_id.eq.${athleteId})`,
  ].filter(Boolean).join(',');
  // Was a head-only `count: 'exact'`, which is why this drifted from the inbox:
  // a bare count cannot exclude ledger rows or a muted category, because it
  // never sees kind or url. Fetching the rows costs one small result set (only
  // this athlete's, only since their last open) and lets the same
  // countsTowardBadge rule decide here as in computeUnreadCounts.
  const { data: rows } = await readAllRows((from, to) => supabase
    .from('scheduled_notifications')
    .select(BADGE_COLUMNS, from === 0 ? { count: 'exact' } : undefined)
    .eq('status', 'sent')
    .gt('last_sent_at', since)
    .or(orClause)
    .order('id')
    .range(from, to));
  const me = { ...a, id: athleteId };
  await addTracks(supabase, [me], (rows || []) as Array<{ audience_type: string }>);
  const prefs = prefsMap.get(athleteId);
  const over = await overCoverRows(supabase, (rows || []) as CoverMarked[]);
  const counted = ((rows || []) as Array<{ kind: string; url: string | null; audience_type: string; audience_id: string | null; last_sent_at: string }>)
    .filter((n) => !over.has(n) && countsTowardBadge(n, me, athleteId, since, prefs));
  // Read only when there is a shoe alert to leave out.
  const shoesHidden = counted.some((n) => n.kind === SHOE_ALERT_KIND) && (await shoesHiddenFor([{ ...a, id: athleteId }])).has(athleteId);
  const rowCount = shoesHidden ? counted.filter((n) => n.kind !== SHOE_ALERT_KIND).length : counted.length;
  // Plus the chat. This is the foreground self-heal path, so it is also the thing
  // that CLEARS the badge after the athlete reads a thread: Stream's count drops the
  // moment they open it, and the badge follows on the next heal.
  return rowCount + chat;
}

/**
 * Send a push payload to a set of subscriptions. Dead subscriptions (404/410)
 * are pruned. Returns how many were delivered.
 *
 * Thin wrapper over sendPushDetailed for the many callers that only need the
 * total. Prefer sendPushDetailed for fan-outs, where a single total says
 * nothing about which recipient actually got anything.
 */
export async function sendPushToSubscriptions(subs: SubRow[], payload: PushPayload): Promise<number> {
  const { sent } = await sendPushDetailed(subs, payload);
  return sent;
}

/** No status (a timeout, a broken line) or a server error: the push service may have taken it. 503 = it did not (lib/http/retry). */
export const noClearAnswer = (status: number | undefined) => !status || (status >= 500 && status !== 503);

/**
 * Send a push payload and report, per athlete, how many of their devices it
 * actually reached.
 *
 * Every early return and every swallowed error in here used to be completely
 * silent — no log line, no counter, no status change anywhere — while
 * persistNotifications simultaneously wrote `status:'sent', sent_count:1` for
 * each recipient regardless. A morning where 260 teammate notifications
 * reached zero phones was therefore indistinguishable, from any record the app
 * kept, from a morning where they all arrived. Every `return 0` below now says
 * why, and the real per-athlete count is handed back so the persisted rows can
 * tell the truth.
 */
export async function sendPushDetailed(
  subs: SubRow[],
  payload: PushPayload,
  /** Called right before the first device is sent to: a throw before it means nobody got anything. */
  onStart?: () => void,
): Promise<{ sent: number; byAthlete: Record<string, number>; unsure?: string[] }> {
  const empty = { sent: 0, byAthlete: {} as Record<string, number> };
  if (subs.length === 0) return empty;
  // A pending (not-yet-approved) actor notifies nobody but themselves (#481/#482
  // follow-up) — the push half of the one actor gate; persistNotifications is the
  // inbox half. Only payloads that name an actor are checked: a staff alert ABOUT
  // a pending runner (signup, delete request) carries no actor here on purpose.
  if (payload.actorAthleteId && await pendingActorCached(payload.actorAthleteId)) {
    const actor = payload.actorAthleteId;
    subs = subs.filter((s) => s.athlete_id === actor);
    if (subs.length === 0) return empty;
  }
  // Dev surface: no web push to anyone (the dev DB may hold a real person's old subscription).
  if (isDevSurface()) {
    console.warn(`[push] dev surface — suppressed "${pushWord(payload)}" for ${subs.length} subscription(s)`);
    return empty;
  }
  // Item 142: a send to a group waits for the owner's yes (lib/notifications/send-approval). Throws when that is not known: nobody got anything.
  const waitsAs = await heldAs([payload.kind, payload.quietKind, payload.category]);
  if (waitsAs) {
    const ids = [...new Set(subs.map((s) => s.athlete_id).filter(Boolean))];
    await holdParts(waitsAs, payload.url, [{ t: 'push', ids, payload: { ...payload } }], [{ title: payload.title, body: payload.body, ids }]);
    onStart?.();
    return empty;
  }
  // This push's own number, the same on every device (lib/push-deliveries, migration 171): each
  // device's row says whether the push service took it, and the phone stamps it when shown.
  const nid = randomUUID();
  const deliveries: DeliveryRow[] = [];
  const note = (list: SubRow[], accepted: boolean, error: string | null) => {
    for (const s of list) deliveries.push({ nid, athlete_id: s.athlete_id || null, subscription_id: s.id, kind: payload.kind ?? payload.category ?? null, title: payload.title.slice(0, 120), accepted, error });
  };
  // Task 196: a dry run needs no keys — nothing leaves the process (lib/push-dry-run).
  const dry = pushDryRunTransport();
  if (dry) console.warn(`[push] dry run — "${pushWord(payload)}" for ${subs.length} subscription(s), nothing sent`);
  if (!dry && !ensureConfigured()) {
    // Web-push can't go out, but an iOS device still can (APNs has its own keys).
    const web = subs.filter((s) => !s.apns_token);
    if (web.length > 0) console.warn(`[push] VAPID keys missing — dropped "${pushWord(payload)}" for ${web.length} subscription(s)`);
    subs = subs.filter((s) => s.apns_token);
    if (subs.length === 0) return empty;
  }
  const apns = dry ? null : apnsConfig();
  if (!dry) subs = subs.filter((s) => !s.apns_token || apns);
  const supabase = createServerClient();

  // While maintenance mode is ON, only the allowlist (+ approvers) may receive
  // ANY push — everyone else is walled off from the app, so don't nag them.
  const beforeMaintenance = subs.length;
  const allSubs = subs;
  subs = await filterForMaintenance(subs);
  note(allSubs.filter((x) => !subs.includes(x)), false, 'maintenance');
  if (subs.length === 0) {
    await recordDeliveries(deliveries);
    console.warn(`[push] maintenance allowlist dropped all ${beforeMaintenance} subscription(s) for "${pushWord(payload)}"`);
    return empty;
  }

  // Respect each athlete's per-category notification preference (default: on).
  const beforeCategory = subs.length;
  const wanted = subs;
  subs = await filterByCategory(subs, payload.category, payload.orCategory);
  note(wanted.filter((x) => !subs.includes(x)), false, 'muted');
  if (subs.length === 0) {
    await recordDeliveries(deliveries);
    console.warn(`[push] category "${payload.category}" muted by all ${beforeCategory} recipient(s) of "${pushWord(payload)}"`);
    return empty;
  }

  // Quiet hours (lib/notifications/quiet-hours.ts): inside a recipient's window the
  // buzz is dropped (the inbox row is still written by the sender), a direct coach
  // message breaks through, and a staff pain alert is re-sent when THEIR window ends.
  // Fails open: a failed read sends as before.
  if (!payload.deferred) {
    try {
      const ids = [...new Set(subs.map((s) => s.athlete_id).filter(Boolean))];
      const qrows = await byParts(ids, async (part) => {
        try {
          const { data } = await supabase.from('athletes').select('id, notification_prefs').in('id', part);
          return (data || []) as Array<{ id: string; notification_prefs: unknown }>;
        } catch (err) { noteSwallowed('push.sendPush', err); return []; /* fail open */ }
      });
      const now = Date.now();
      const quietDrop = new Set<string>();
      const quietKind = payload.kind ?? payload.quietKind;
      // SC-2: a member's own plan / training reminder is held, not dropped, while the club flag is on (one read).
      let hold: boolean | null = quietKind && HELD_KINDS.includes(quietKind) ? null : false;
      for (const r of qrows) {
        const q = readQuietHours(r.notification_prefs);
        if (hold === null && quietDecision(quietKind, q, now) !== 'send') hold = await quietHoldOn(supabase);
        const d = quietDecision(payload.kind ?? payload.quietKind, q, now, { hold: hold === true, morning: !!payload.holdOverQuiet });
        if (d === 'send') continue;
        quietDrop.add(r.id);
        if (d === 'defer') {
          await supabase.from('scheduled_notifications').insert({
            kind: QUIET_DEFERRED_KIND,
            // The source context, so delivery re-checks eligibility instead of trusting a
            // stale copy (2026-11-22): the original kind (in created_by — no migration) and
            // the runner it is about.
            created_by: `${DEFERRED_SOURCE_PREFIX}${quietKind ?? ''}`,
            actor_athlete_id: payload.actorAthleteId ?? null,
            ...(payload.holdOverQuiet ? { actor_athlete_id: payload.holdOverQuiet } : {}),
            title_he: payload.title, body_he: payload.body,
            url: payload.url ?? null,
            audience_type: 'athlete', audience_id: r.id,
            schedule_type: 'once', status: 'scheduled',
            next_run_at: new Date(now + msUntilQuietEnds(q, now)).toISOString(),
          });
        }
      }
      if (quietDrop.size > 0) {
        const kept = subs.filter((s) => !quietDrop.has(s.athlete_id));
        note(subs.filter((s) => quietDrop.has(s.athlete_id)), false, 'quiet');
        subs = kept;
        if (subs.length === 0) { await recordDeliveries(deliveries); return empty; }
      }
    } catch (err) { noteSwallowed('push.sendPush', err); /* fail open */ }
  }

  // Ghosts a working sibling exposes (lib/push-ghosts.ts): deleted, and not sent to.
  // Best effort — a failed lookup sends to everything, as before.
  try {
    const ids = [...new Set(subs.map((s) => s.athlete_id).filter(Boolean))];
    if (ids.length > 0) {
      // Both rules below compare one person's own devices, so a part that was not read keeps every endpoint of its people.
      const health = await byParts(ids, async (part) => {
        try {
          const { data } = await supabase
            .from('push_subscriptions')
            .select('id, athlete_id, created_at, last_success_at, user_agent')
            .in('athlete_id', part);
          return (data || []) as Array<SubHealth & SubDevice>;
        } catch { return []; }
      });
      const ghosts = siblingGhosts(health);
      if (ghosts.length > 0) {
        await supabase.from('push_subscriptions').delete().in('id', ghosts);
        const gone = new Set(ghosts);
        subs = subs.filter((s) => !gone.has(s.id));
        console.warn(`[push] pruned ${ghosts.length} endpoint(s) a confirming sibling proves dead`);
        if (subs.length === 0) return empty;
      }
      // One copy per phone (lib/push-ghosts.ts duplicateInstalls): the other installs
      // on the same phone are skipped, not deleted.
      const dupes = new Set(duplicateInstalls(health.filter((h) => !ghosts.includes(h.id))));
      if (dupes.size > 0) subs = subs.filter((s) => !dupes.has(s.id));
      // …and one copy between the iPhone app and the website on the same iPhone.
      const appIds = subs.filter((s) => s.apns_token).map((s) => s.id);
      if (appIds.length > 0 && appIds.length < subs.length) {
        const apps = await byParts(appIds, async (part) => {
          const { data } = await supabase.from('athlete_devices').select('athlete_id, last_seen_at').in('id', part);
          return (data || []) as Array<{ athlete_id: string; last_seen_at: string | null }>;
        });
        const beside = new Set(websiteBesideIphoneApp(health, apps));
        if (beside.size > 0) subs = subs.filter((s) => s.apns_token || !beside.has(s.id));
      }
    }
  } catch {
    // keep going with every endpoint
  }

  // Badge is a per-athlete unread count (unless the caller pinned one explicitly).
  const athleteIds = [...new Set(subs.map((s) => s.athlete_id).filter(Boolean))];
  const unread = payload.badge != null ? {} : await computeUnreadCounts(athleteIds);

  let sent = 0;
  const byAthlete: Record<string, number> = {};
  const deadIds: string[] = [];
  const deadApns: string[] = [];
  // Dead since a known time: cleared only in a row that was registered before it.
  const diedApns: Array<{ id: string; token: string; at: number }> = [];
  const failures: string[] = [];
  // Whose device gave no answer (a timeout): the push may be on the phone all the same.
  const unsure = new Set<string>();
  const scope = actionScopeFor(payload);

  onStart?.();
  await Promise.all(
    subs.map(async (s) => {
      // Each athlete's devices get that athlete's own badge count + their own
      // athleteId, so an OS-level notification action (which runs in the SW,
      // with no page/localStorage to read from) knows who's acting.
      const badge = payload.badge != null ? payload.badge : (unread[s.athlete_id] ?? 1);
      // …and, when the notification has action buttons, that athlete's own
      // signed authorization to press them. Minted per recipient here because
      // this is the only point that knows who the payload is going to, so a
      // token can never authorize anyone but the device that received it.
      const actionToken = scope ? signActionToken(s.athlete_id, scope) : null;
      const body = JSON.stringify({
        ...payload,
        // The server's own, not the browser's (undefined = left out). Apple's payload names its fields one by one (lib/apns.ts).
        holdOverQuiet: undefined,
        orCategory: undefined,
        approval: undefined,
        nid,
        ...(payload.approval ? { approvalId: payload.approval.id, version: payload.approval.version } : {}),
        badge,
        athleteId: s.athlete_id,
        ...(actionToken ? { actionToken } : {}),
      });
      if (dry) {
        const r = await dry({ subscriptionId: s.id, athleteId: s.athlete_id, channel: s.apns_token ? 'apns' : 'webpush', body });
        if (r.ok) {
          sent++;
          byAthlete[s.athlete_id] = (byAthlete[s.athlete_id] || 0) + 1;
          note([s], true, DRY_RUN_MARK);
        } else {
          note([s], false, `${DRY_RUN_MARK}:${r.status}`);
          if (isDeadStatus(r.status)) (s.apns_token ? deadApns : deadIds).push(s.id);
          else failures.push(`${DRY_RUN_MARK}:${s.id}=${r.status}`);
        }
        return;
      }
      if (s.apns_token) {
        if (!apns) return;
        const r = await sendApns(apns, s.apns_token, buildApnsPayload(payload, { nid, badge, athleteId: s.athlete_id }), { collapseId: payload.tag });
        if (r.ok) {
          sent++;
          byAthlete[s.athlete_id] = (byAthlete[s.athlete_id] || 0) + 1;
          note([s], true, null);
        } else {
          note([s], false, `apns:${r.status}${r.reason ? ` ${r.reason}` : ''}`.slice(0, 80));
          if (noClearAnswer(r.status)) unsure.add(s.athlete_id);
          if (r.dead && r.diedAt) diedApns.push({ id: s.id, token: s.apns_token, at: r.diedAt });
          else if (r.dead) deadApns.push(s.id);
          else failures.push(`apns=${r.status} ${r.reason ?? ''}`);
        }
        return;
      }
      try {
        // Retried only when the push service certainly didn't take it (refused, 429, 503) —
        // a timeout may already be on the phone (lib/http/retry.ts).
        await withRetry('webpush', () => webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          body,
          { timeout: OUTBOUND_TIMEOUT_MS.webpush },
        ), { idempotent: false, onRetry: logRetry });
        sent++;
        byAthlete[s.athlete_id] = (byAthlete[s.athlete_id] || 0) + 1;
        note([s], true, null);
      } catch (err: unknown) {
        const status = (err as { statusCode?: number })?.statusCode;
        if (noClearAnswer(status)) unsure.add(s.athlete_id);
        note([s], false, String(status ?? (err as Error)?.message ?? 'unknown').slice(0, 80));
        if (status === 404 || status === 410) deadIds.push(s.id);
        // other errors (network/timeout): leave the subscription in place, but
        // say so. These were swallowed entirely, which meant an expired VAPID
        // key (401/403), an oversized payload (413), or push-service rate
        // limiting (429) all looked exactly like a normal quiet morning.
        else failures.push(`${s.endpoint.split('/')[2] ?? 'unknown'}=${status ?? errorCode(err)}`);
      }
    }),
  );

  if (deadIds.length > 0) {
    await supabase.from('push_subscriptions').delete().in('id', deadIds);
  }
  if (deadApns.length > 0) {
    // 410 Unregistered: the app was deleted. Clear the token, keep the device row
    // (its watch-delivery credentials are a separate thing). The app sends it again only with its next registration.
    try { await supabase.from('athlete_devices').update({ apns_token: null }).in('id', deadApns); } catch (err) { noteSwallowed('push.clearDeadApns', err); /* best effort */ }
  }
  for (const d of diedApns) {
    // The phone may have registered again since, also while this send was on its way: then the token is alive, and stays.
    try { await supabase.from('athlete_devices').update({ apns_token: null }).in('id', [d.id]).eq('apns_token', d.token).lt('created_at', new Date(d.at).toISOString()); } catch (err) { noteSwallowed('push.clearDeadApns', err); /* best effort */ }
  }
  await recordDeliveries(deliveries);

  // Deliberately NOT stamping last_success_at here, even though every send
  // counted above was accepted with a 2xx. Acceptance is not delivery: Apple returns
  // 201 for an endpoint that is still registered but no longer bound to a live
  // service worker, so stamping here marked ghosts as freshly alive and made
  // the column useless as evidence — it could never single out a dead
  // endpoint, because nothing a dead endpoint does looks different from here.
  // The only writer is now /api/push/receipt, which the service worker calls
  // after showNotification actually resolved on the device.
  if (failures.length > 0) {
    console.warn(`[push] "${pushWord(payload)}": ${failures.length}/${subs.length} failed — ${failures.join(', ')}`);
  }
  if (sent === 0) {
    console.warn(`[push] "${pushWord(payload)}": reached 0 of ${subs.length} subscription(s) (${deadIds.length} pruned as dead)`);
  }
  return { sent, byAthlete, ...(unsure.size ? { unsure: [...unsure] } : {}) };
}

/**
 * Resolve an audience descriptor to the set of push subscriptions to send to.
 * 'all' = every athlete of the club; 'group' = athletes in a group;
 * 'academy' = academy members (`is_academy`); 'academy_teams' / 'academy_online' = of them, whom staff put in that track; 'athlete' = a single athlete. Returns [] on unknown input.
 * Throws PeopleNotRead when the people, or all of their devices, could not be read: that is not "nobody".
 * `wholePack`: also its online trainees, for a post that a teammate wrote.
 * `shortReads`, for a job that tries again: the list of people alone. The devices are not in it: with half of them read the
 * send goes on with that half, and who is allowed in is not known when not read.
 * `someWillDo`, for a sender that does not try again: see subscriptionsForAthletes.
 */
export async function resolveAudience(
  audienceType: string,
  audienceId: string | null,
  opts: { shortReads?: boolean; wholePack?: boolean; someWillDo?: boolean } = {},
): Promise<SubRow[]> {
  const supabase = createServerClient(opts);

  let athleteIds: string[] = [];
  if (audienceType === 'athlete' && audienceId) {
    athleteIds = [audienceId];
  } else if (audienceType === 'group' && audienceId) {
    const { data, error } = await supabase.from('athletes').select('id').eq('group_id', audienceId);
    if (error) throw new PeopleNotRead('the group', error);
    athleteIds = (data || []).map((a) => a.id);
    // `academy_online_apart`: what the staff send a pack is not for a trainee they marked online.
    if (!opts.wholePack && athleteIds.length) {
      const apart = await onlineApart(supabase);
      athleteIds = athleteIds.filter((id) => !apart.has(id));
    }
  } else if (audienceType === 'academy') {
    const { data, error } = await supabase.from('athletes').select('id').eq('coach_id', COACH_ID).eq('is_academy', true);
    if (error) throw new PeopleNotRead('the academy', error);
    athleteIds = (data || []).map((a) => a.id);
  } else if (audienceTrack(audienceType)) {
    try { athleteIds = await trackMemberIds(supabase, audienceTrack(audienceType)!); } catch (err) { throw new PeopleNotRead('the academy track', err); }
  } else if (audienceType === 'all') {
    // The club's own admin account is not a runner (prefs.ts isClubAccount).
    const { data, error } = await readAllRows<{ id: string }>((from, to) => supabase.from('athletes').select('id').eq('coach_id', COACH_ID)
      .or(`role.is.null,role.neq.${CLUB_ACCOUNT_ROLE}`).order('id').range(from, to));
    if (error) throw new PeopleNotRead('the club', error);
    athleteIds = (data || []).map((a) => a.id);
  }

  if (athleteIds.length === 0) return [];
  return subscriptionsForAthletes(athleteIds, { orThrow: true, someWillDo: opts.someWillDo });
}

/**
 * Given athlete rows (id + status), the ids that must not be notified at all.
 *
 * Somebody the app is refusing to let in does not get pushed to. They are sitting on
 * the AccessBlocked screen — waiting for approval, or with access removed — so every
 * notification is an invitation to tap through to a wall: a teammate's run they
 * cannot open, a plan they cannot see. The pending case is what made this urgent,
 * because a Strava sign-in now lands there and such an account can genuinely hold a
 * subscription (it has a session, it can install the PWA, it can be asked for
 * permission) while having access to not one screen a notification links to.
 *
 * A revoked member is the sharper version of the same thing: their subscription
 * outlives their access, so the club went on pushing its social traffic at somebody
 * it had removed.
 *
 * Only an explicit non-active status silences. An id missing from the read — legacy
 * staff who live in `coaches`, an athlete row that no longer resolves — is NOT
 * silenced, for the same reason every other filter in this file fails open: a member
 * who quietly stops hearing from the club is the worse bug.
 *
 * Pure; the DB round trip is in filterBlockedRecipients below.
 */
export function computeSilencedAthleteIds(
  athleteRows: Array<{ id: string; status?: string | null }>,
): Set<string> {
  return new Set(athleteRows.filter((a) => a.status !== 'active').map((a) => a.id));
}

/** Drop subscriptions belonging to an account that cannot use the app. Fails OPEN. */
async function filterBlockedRecipients(subs: SubRow[]): Promise<SubRow[]> {
  if (subs.length === 0) return subs;
  try {
    const supabase = createServerClient();
    const ids = [...new Set(subs.map((s) => s.athlete_id).filter(Boolean))];
    // A part that was not read silences nobody of its own people; the others are still held back.
    const parts = await Promise.all(inChunks(ids).map((chunk) => supabase.from('athletes').select('id, status').in('id', chunk)));
    const silenced = computeSilencedAthleteIds(parts.flatMap(({ data, error }) => (error ? [] : data || []) as Array<{ id: string; status: string | null }>));
    if (silenced.size === 0) return subs;
    return subs.filter((s) => !silenced.has(s.athlete_id));
  } catch {
    return subs; // fail open
  }
}

/**
 * Push subscriptions for an explicit list of athlete ids (e.g. RSVP non-responders).
 *
 * This is the single choke point every send path goes through — resolveAudience for a
 * broadcast, notifyAthlete for a personal ping, notifyStaff for management alerts,
 * notifyTeammatesOfActivity for the social fan-out — which is why "may this person be
 * in the app at all" is filtered here and not in each of them separately.
 *
 * `orThrow`, for a sender that marks what it sent: PeopleNotRead when a read failed and no device was found. With some
 * devices found it goes on with those, as always, because trying again would reach them twice.
 * A list longer than one read can also come back for some of its people only. That is PeopleNotRead too: nothing went out
 * yet, and such a sender asks again. `someWillDo`, for one that never asks again: it goes on with whom it has.
 * Without `orThrow` (a pain or a watch notice, a personal one) it always goes on: some who hear are better than nobody.
 * Going on after a failed read is logged, with how many people were in it.
 * `onFailedRead`: told when a read failed, so somebody with no device here may have one.
 */
export async function subscriptionsForAthletes(athleteIds: string[], opts: { orThrow?: boolean; someWillDo?: boolean; onFailedRead?: () => void } = {}): Promise<SubRow[]> {
  const { devices, error, unread, partly } = await readPushDevices(athleteIds);
  if (!error) return devices;
  opts.onFailedRead?.();
  if (opts.orThrow && (devices.length === 0 || (partly && !opts.someWillDo))) throw new PeopleNotRead('the devices', error);
  console.error(`[push] devices not read for ${unread} of ${new Set(athleteIds).size} people, going on with ${devices.length} devices:`, errorCode(error));
  return devices;
}

/**
 * The one choice of devices, for a send and for a screen that says who a send reaches.
 * `failed` = a read did not answer, so somebody without a device here may still have one:
 * a send goes on with what it has, a screen must not call that "off" (pushReach).
 * `error` = why, except for a table or column that is not there yet: trying again would not help.
 * `unread` = how many people were in a read that failed. `partly` = one kind of device was read for some of the people
 * and not for others, which only a list longer than one read can have.
 */
async function readPushDevices(athleteIds: string[], anyStatus = false): Promise<{ devices: SubRow[]; failed: boolean; error?: unknown; unread: number; partly: boolean }> {
  if (athleteIds.length === 0) return { devices: [], failed: false, unread: 0, partly: false };
  const supabase = createServerClient();
  // Each person once, so that nobody is in two reads and gets a push twice.
  const chunks = inChunks([...new Set(athleteIds)]);
  const web = await Promise.all(chunks.map(async (chunk) => {
    const { data, error } = await supabase
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth, athlete_id')
      .in('athlete_id', chunk);
    return { devices: (data || []) as SubRow[], failed: !!error, error: error as unknown };
  }));
  const ios = await Promise.all(chunks.map((chunk) => apnsDevicesForAthletes(chunk)));
  const seen = new Set<string>();
  const phones = ios.flatMap((p) => p.devices).filter((d) => !seen.has(d.apns_token!) && !!seen.add(d.apns_token!)); // one token = one phone
  const some = (parts: Array<{ failed: boolean }>) => parts.some((p) => p.failed) && !parts.every((p) => p.failed);
  const all = [...web.flatMap((p) => p.devices), ...phones];
  return {
    devices: anyStatus ? all : await filterBlockedRecipients(all),
    failed: [...web, ...ios].some((p) => p.failed),
    error: [...web, ...ios].map((p) => p.error).find((e) => e && !isSchemaMissing(e)),
    unread: chunks.reduce((n, chunk, i) => n + (web[i].failed || ios[i].failed ? chunk.length : 0), 0),
    partly: some(web) || some(ios),
  };
}

/** What a staff screen may know about a member's devices: how many, and whether one is the iPhone app. */
export interface PushReach { devices: number; iphone: boolean }

/**
 * Who of these athletes a push reaches, by the same choice a send makes (MG-01: screens that
 * counted only push_subscriptions called a member with just the iPhone app "notifications off").
 * One entry per person; nobody in the map = no device. null = could not be read, after a second
 * try: not known, never "off". No token, endpoint or device id leaves here.
 *
 * `anyStatus` asks a different question, "did they turn notifications on": it keeps members a
 * send skips because they are not active yet. For the setup steps and the way in.
 */
export async function pushReach(athleteIds: string[], { anyStatus = false }: { anyStatus?: boolean } = {}): Promise<Map<string, PushReach> | null> {
  const chunks = inChunks([...new Set(athleteIds)]);
  const read = (chunk: string[]) => readPushDevices(chunk, anyStatus).catch(() => ({ devices: [] as SubRow[], failed: true }));
  const parts = await Promise.all(chunks.map(async (chunk) => {
    const first = await read(chunk);
    return first.failed ? read(chunk) : first;
  }));
  if (parts.some((p) => p.failed)) return null;
  const out = new Map<string, PushReach>();
  for (const d of parts.flatMap((p) => p.devices)) {
    const cur = out.get(d.athlete_id) ?? { devices: 0, iphone: false };
    out.set(d.athlete_id, { devices: cur.devices + 1, iphone: cur.iphone || !!d.apns_token });
  }
  return out;
}

/** Which iPhones count: signed in (not revoked) and holding a push token. */
const livePhones = (athleteIds: string[], columns: string) => createServerClient()
  .from('athlete_devices')
  .select(columns)
  .in('athlete_id', athleteIds)
  .is('revoked_at', null)
  .not('apns_token', 'is', null);

/** When each of these members' live iPhones signed in, for the joiners' timeline. A failed read is nobody. */
export async function iphoneSignIns(athleteIds: string[]): Promise<Array<{ athlete_id: string; created_at: string }>> {
  if (athleteIds.length === 0 || !apnsConfig()) return [];
  const parts = await Promise.all(inChunks([...new Set(athleteIds)]).map((chunk) => livePhones(chunk, 'athlete_id, created_at').order('created_at')));
  return parts.flatMap(({ data, error }) => {
    if (error) console.error('[push] iPhone sign-ins read failed:', errorCode(error));
    return (data ?? []) as unknown as Array<{ athlete_id: string; created_at: string }>;
  });
}

/**
 * The athletes' live iOS devices with an APNs token, as SubRows. Empty when APNs
 * isn't configured (env vars absent) or the read fails (`failed`) — never throws.
 */
async function apnsDevicesForAthletes(athleteIds: string[]): Promise<{ devices: SubRow[]; failed: boolean; error?: unknown }> {
  if (athleteIds.length === 0 || !apnsConfig()) return { devices: [], failed: false };
  try {
    const { data, error } = await livePhones(athleteIds, 'id, athlete_id, apns_token');
    // No table yet (migration 138) is nobody with the iPhone app, not a failed read.
    if (isSchemaMissing(error)) return { devices: [], failed: false };
    if (error || !data) return { devices: [], failed: true, error };
    const seen = new Set<string>();
    const out: SubRow[] = [];
    for (const d of data as unknown as Array<{ id: string; athlete_id: string; apns_token: string | null }>) {
      if (!d.apns_token || seen.has(d.apns_token)) continue; // one token = one phone
      seen.add(d.apns_token);
      out.push({ id: d.id, endpoint: 'apns', p256dh: '', auth: '', athlete_id: d.athlete_id, apns_token: d.apns_token });
    }
    return { devices: out, failed: false };
  } catch (err) {
    return { devices: [], failed: true, error: err };
  }
}

/**
 * How recently a run must have FINISHED for its social announcement to be worth
 * sending. See isFreshEnoughToAnnounce.
 */
export const ANNOUNCE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Is this run recent enough to tell anybody about?
 *
 * Exists because of a measured incident on 2026-09-08: a member connected, the
 * first sync pulled 109 historical activities in ten minutes, every one of them
 * was a genuinely new `athlete_activities` row, and so every one of them fired
 * the teammate fan-out. Their followers got 109 pushes announcing runs from
 * months ago. "New to us" is not the same claim as "just happened", and this
 * fan-out is the one place that conflated them.
 *
 * The rule is a window on the run, not on the member: a run that ended more than
 * ANNOUNCE_WINDOW_MS ago is never announced, whoever it belongs to and whatever
 * caused it to arrive late. That covers the first connection, a re-connection, a
 * sync that was broken for a week and then fixed, and a hand-run backfill — all
 * of which produce the same burst of stale-but-new rows. The identical rule and
 * the identical window already guard the "customize your post" nudge in the
 * Garmin sync, which hit this problem first.
 *
 * THE ALTERNATIVE, and why not: compare the run against the moment the athlete
 * connected (`garmin_authed_at`, or the row's `created_at`), which is how the
 * request was originally phrased — "only runs that finish from that moment
 * onward". Rejected on a timezone fact, not a preference. `start_time` holds
 * LOCAL wall-clock with no offset, so a run finished an hour ago in Israel
 * (UTC+3) parses three hours BEHIND a real UTC connection timestamp, and the
 * anchor would silently swallow the genuine "welcome, they just ran" push it
 * exists to allow. Against a 24h window that same 3h error is harmless and
 * always errs toward sending. `created_at` is wrong for a second reason: a
 * member who joins by email in March and connects Garmin in September has six
 * months of history that is all *after* their row was created.
 *
 * Fails OPEN — an unparseable or missing start time announces, because that was
 * the behaviour before this guard existed and silently dropping a real run's
 * announcement is the worse of the two failures.
 */
export function isFreshEnoughToAnnounce(
  startTime: string | null | undefined,
  durationSeconds?: number | null,
  now: number = Date.now(),
): boolean {
  if (!startTime) return true;
  const startedAt = new Date(startTime).getTime();
  if (Number.isNaN(startedAt)) return true;
  // Measured from the END of the run ("runs that FINISH from now on"), which for
  // a three-hour long run is the difference between announcing it and not.
  const endedAt = startedAt + Math.max(0, (durationSeconds || 0) * 1000);
  return now - endedAt < ANNOUNCE_WINDOW_MS;
}

/**
 * Drops followers whose effective `teammateRuns` is `picked` without this runner — including every
 * member who never chose, since that is the default (prefs.ts readTeammateRuns). Fails open (all
 * followers) on a read error, like filterByCategory — a missed preference must not silence the club.
 */
export async function followersWhoPickedOrAll(
  supabase: ReturnType<typeof createServerClient>, followerIds: string[], runnerId: string,
): Promise<string[]> {
  const drop = new Set(await byParts(followerIds, async (part) => {
    try {
      const { data, error } = await supabase.from('athletes').select('id, role, notification_prefs').in('id', part);
      if (error || !data) return [];
      return (data as Array<{ id: string; role?: string | null; notification_prefs: unknown }>)
        .filter((r) => { const t = readTeammateRuns(r.notification_prefs, isStaffRole(r.role), r.role); return t.scope === 'picked' && !t.picked.includes(runnerId); })
        .map((r) => r.id);
    } catch {
      return []; // fail open
    }
  }));
  return followerIds.filter((id) => !drop.has(id));
}

/**
 * Notify an athlete's followers (everyone with an athlete_follows row where
 * followee_id = this athlete — see migration 060) that they just finished a
 * run. The push carries a fixed header title and puts who-did-what in the
 * body (Strava's shape — see the copy block below); the persisted history row
 * keeps the name in the title instead, because that screen is a bare list.
 * Either way it stops at name + distance — full stats (pace, duration, HR)
 * are a tap away on the feed, not worth the noise in the notification
 * itself. This is deliberately scoped to "friends I
 * follow", not the athlete's training group: follow is opt-in per-person, so
 * it's a much more relevant audience than everyone who happens to share a
 * pace group.
 * Call this ONLY right after a genuinely NEW athlete_activities row is
 * inserted (never on a re-sync of an activity already known — see the
 * Strava/Garmin sync-activities routes for how "new" is determined there).
 * "Genuinely new" is necessary and NOT sufficient: a first sync backfills
 * months of history as new, so `startTime`/`durationSeconds` are required and
 * a run that finished long ago is dropped here (isFreshEnoughToAnnounce).
 *
 * No-op if the athlete has no followers, or no follower has a push
 * subscription. Each follower's 'teammates' mute preference is respected
 * automatically via sendPushToSubscriptions — callers do not need a separate
 * mute check. Callers MUST wrap this call in try/catch: a push failure here
 * must never break the activity sync that triggered it.
 */
export async function notifyTeammatesOfActivity(activity: {
  athleteId: string;
  /** Unique per activity — keys the notification `tag` so it can't duplicate. */
  activityKey: string | number;
  /** The real athlete_activities.id (UUID) — lets a follower give kudos directly from this notification. */
  activityId: string;
  distanceMeters: number;
  /** athlete_activities.start_time — LOCAL wall-clock, as both syncs store it. */
  startTime: string | null | undefined;
  /** athlete_activities.duration, seconds. */
  durationSeconds?: number | null;
}): Promise<number> {
  // Before anything else, including the athlete lookup: a backfill runs this
  // hundreds of times and the answer needs no query.
  if (!isFreshEnoughToAnnounce(activity.startTime, activity.durationSeconds)) return 0;

  // A run with no distance has nothing to announce. The whole notification is
  // "<name> finished a run • <km>", so a zero renders as "0.0 ק"מ" — a sentence
  // that tells its reader nothing and, ten of them deep, reads as a broken app.
  //
  // Not hypothetical: on 2026-09-08 one athlete's Strava account turned out to
  // hold ten GPS-less recordings (has_latlng false, distance 0, HR only —
  // Strava reports exactly 0 for those, and `distance` here is passed straight
  // through from it), and the club was told about all ten. They are also
  // invisible to hasCrossSourceDuplicate, which bails on a zero distance and
  // could not match the times anyway: with no GPS, Strava has no timezone to
  // localize with, so `start_date_local` comes back as UTC and lands hours away
  // from the Garmin row for the same physical run.
  //
  // Zero exactly, not a floor — a 300m run is a real, if short, run, and the
  // club has announced those before.
  if (!activity.distanceMeters || activity.distanceMeters <= 0) return 0;

  const supabase = createServerClient();
  const { data: athlete } = await supabase
    .from('athletes')
    .select('name, gender, avatar_url, approved, status, email')
    .eq('id', activity.athleteId)
    .maybeSingle();
  if (!athlete) return 0;
  // Not approved yet (#77): the club doesn't hear about their runs until they're in.
  if ((athlete as { approved?: boolean | null }).approved === false) return 0;
  // Nor about a run that still arrives for somebody staff removed.
  if (isClosedRow(athlete)) return 0;
  // A test account's runs never notify followers (migration 201).
  if (await isTestAccount(supabase, activity.athleteId)) return 0;

  const { data: followerLinks } = await supabase
    .from('athlete_follows')
    .select('follower_id')
    .eq('followee_id', activity.athleteId);
  const allFollowerIds = (followerLinks || []).map((f: { follower_id: string }) => f.follower_id);
  if (allFollowerIds.length === 0) return 0;
  // Runs of runners I picked (prefs.ts readTeammateRuns): a follower on "only the runners I picked" —
  // chosen, or the default for a member who never chose — who didn't pick this one gets neither the
  // push nor the history row. `off` and the inherited `teammates` mute are left to the category filter
  // below, as before (row kept, no buzz).
  // U21 youth (migration 414, F4): a youth's run reaches only staff followers, and an adult's reaches no youth.
  const followerIds = await sameWorldRecipients(supabase, activity.athleteId, await followersWhoPickedOrAll(supabase, allFollowerIds, activity.athleteId));
  if (followerIds.length === 0) return 0;

  const subs = await subscriptionsForAthletes(followerIds);
  if (subs.length === 0) return 0;

  const km = (activity.distanceMeters / 1000).toFixed(1);

  // Wording comes from src/lib/notifications/copy.ts, per RECIPIENT language —
  // the runner's own setting is irrelevant here, since this notification is
  // read by their followers. The copy module also owns the Hebrew gendered verb
  // and the no-name fallback, so an English notification can't end up with a
  // Hebrew word wedged into it.
  //
  // The push uses Strava's shape: a fixed header line, then who did what
  // underneath. It used to be the other way round — the whole sentence in the
  // title with a bare `1.7 ק"מ` body — on the reasoning that iOS always shows
  // the title, so the distance couldn't get lost there. Six of these stacked on
  // a lock screen (measured, not imagined) is what changed the answer: six
  // different long sentences read as noise, where a repeated header reads as
  // one channel you can skim. The distance moves into the body next to the name
  // so it still travels with the sentence rather than standing alone.
  //
  // The in-app history keeps the name in the LABEL (it renders title as label,
  // body as sublabel — notifications/page.tsx:269). A fixed header works on a
  // lock screen, where iOS adds "from Madregot" and the club icon around it,
  // but the history is a bare list of rows: twenty identical "פעילות חדשה"
  // labels would push every name into the second line and make the one screen
  // built for scanning them unscannable. Hence four strings, not two.
  const copyFor = (locale: NotificationLocale) =>
    teammateActivityCopy(locale, { name: athlete.name, gender: athlete.gender, km });

  // Deep-links to the club feed focused on THIS run. It used to point at
  // /dashboard/activities?kudos=…, which could not work two ways over: that
  // page filters to the viewer's OWN activities for a non-coach, so the run
  // being announced was never on it, and nothing there read the query param
  // anyway — so tapping "X finished a run" dumped you at the top of your own
  // feed. /feed reads ?activity= and pulls that exact card up (via
  // the feed item the trg_feed_item_for_activity trigger already creates for
  // every activity), which is also where kudos/comments live.
  const url = `/feed?activity=${activity.activityId}`;

  // Send BEFORE persisting — same reasoning as notifyAthlete: computeUnreadCounts
  // (inside sendPushToSubscriptions) adds +1 per recipient for "the notification
  // being delivered right now", assuming its row isn't in the DB yet. Persisting
  // first would double-count it and inflate every follower's app-icon badge by 1.
  // Item 142: named, because the payload names no kind: about one thing one person did, so it never waits.
  const { sent, byAthlete } = await withSendName('kudos_activity', () => sendPushLocalized(subs, (locale) => ({
    title: copyFor(locale).pushTitle,
    body: copyFor(locale).pushBody,
    url,
    tag: `teammate-activity-${activity.activityKey}`,
    category: TEAMMATE_RUNS_CATEGORY,
    actions: [{ action: 'kudos', title: KUDOS_ACTION_LABEL[locale] }],
    kudosActivityId: activity.activityId,
    // Both are sent and BOTH are ignored on iOS — measured from a real lock
    // screen, not assumed: Itai Spiegel has a Google profile photo in
    // avatar_url, his notification arrived with `icon` set to it, and iOS drew
    // the club's app icon anyway. WebKit's Web Push takes the notification
    // image from the installed PWA's manifest icon and nothing else; `image`
    // (the expanded banner) it doesn't implement at all. Strava can show a
    // runner's photo because a native app can attach one — a PWA cannot.
    // Kept because Chrome/Android does honour both.
    ...(athlete.avatar_url ? { icon: athlete.avatar_url, image: athlete.avatar_url } : {}),
  })));

  // Persist one row per follower (not just push) so this shows up in each
  // follower's Notification Center history afterward, same as any other
  // social-activity notification — best-effort, never blocks/undoes the push above.
  // byAthlete is threaded through so a row that reached nobody records 0 rather
  // than claiming a delivery: this exact fan-out is the one that wrote 260
  // "sent" rows for a morning where every single push was silently discarded.
  //
  // Localized per follower for the same reason the push is: these rows ARE the
  // in-app history, so a Hebrew row here would undo the setting the moment the
  // athlete opened the app. Followers with no subscription still get a row (they
  // are in followerIds, not just in subs), so their language is looked up
  // separately rather than reused from the send above.
  const historyLocales = await localesForAthletes(followerIds);
  await persistNotifications(followerIds.map((followerId) => {
    const copy = copyFor(historyLocales.get(followerId) ?? DEFAULT_NOTIFICATION_LOCALE);
    return {
      athleteId: followerId,
      kind: 'kudos_activity',
      actorAthleteId: activity.athleteId,
      title: copy.historyTitle,
      body: copy.historyBody,
      url,
    };
  }), byAthlete);

  return sent;
}

/**
 * Persist one scheduled_notifications row per recipient — for fan-out cases
 * (one event, several recipients — e.g. every follower of an athlete who just
 * ran, or every coach when an order comes in) where the actual push is
 * already sent as one batched sendPushDetailed call. Best-effort, never throws;
 * false only when the rows could not be written.
 *
 * Pass `sentByAthlete` (sendPushDetailed's second return value) so each row
 * records how many of THAT recipient's devices the push actually reached. This
 * used to hardcode `sent_count: 1` for every row, which is how 260 rows came to
 * claim they'd been delivered on a morning when not one of them arrived. With
 * the map supplied, 0 means "we have a record of this notification but no
 * device took it" — an honest answer the history could not previously give.
 * Omitting the map keeps the old optimistic 1 for callers that genuinely don't
 * know their per-recipient split.
 */
export async function persistNotifications(
  rows: Array<{
    athleteId: string;
    kind: string;
    actorAthleteId?: string | null;
    title: string;
    body: string;
    url: string;
    /** d0112 (migration 400): what this is about, and its (kind, object, recipient) key — lib/notifications/send.ts. */
    objectId?: string | null;
    dedupKey?: string | null;
    /** They get it only because they cover for a coach: to this day (lib/academy/coach-cover-server.ts). The sender says it; null = not a cover row. */
    coverTo?: string | null;
  }>,
  sentByAthlete?: Record<string, number>,
  /**
   * `staffAlert`: rows going to staff ABOUT the actor (notifyStaff) — a signup or a
   * delete request from a pending runner is exactly what staff must still hear.
   */
  opts?: { staffAlert?: boolean },
): Promise<boolean | void> {
  if (rows.length === 0) return true;
  // Item 142: the inbox row of a group send waits with its push.
  try {
    for (const kind of new Set(rows.map((r) => r.kind))) {
      const waitsAs = await heldAs([kind]);
      if (!waitsAs) continue;
      const mine = rows.filter((r) => r.kind === kind);
      for (const url of new Set(mine.map((r) => r.url))) {
        const some = mine.filter((r) => r.url === url);
        const texts = new Map<string, { title: string; body: string; ids: string[] }>();
        for (const r of some) { const k = `${r.title}\n${r.body}`; const t = texts.get(k) ?? { title: r.title, body: r.body, ids: [] }; t.ids.push(r.athleteId); texts.set(k, t); }
        await holdParts(waitsAs, url, [{ t: 'inbox', rows: some, ...(opts?.staffAlert ? { staffAlert: true } : {}) }], [...texts.values()]);
      }
      rows = rows.filter((r) => r.kind !== kind);
    }
  } catch (err) { noteSwallowed('push.persistNotifications', err); return false; }
  if (rows.length === 0) return true;
  if (!opts?.staffAlert) rows = await withoutPendingActorRows(rows);
  if (rows.length === 0) return true;
  try {
    const supabase = createServerClient();
    const shaped = rows.map((r) => ({
        kind: r.kind,
        title_he: r.title,
        body_he: r.body,
        url: r.url,
        audience_type: 'athlete',
        audience_id: r.athleteId,
        actor_athlete_id: r.actorAthleteId || null,
        schedule_type: 'now',
        status: 'sent',
        last_sent_at: new Date().toISOString(),
        sent_count: sentByAthlete ? (sentByAthlete[r.athleteId] ?? 0) : 1,
        // Only when a sender keyed the row — so every existing insert is byte-for-byte what it was.
        ...(r.objectId ? { object_id: r.objectId } : {}),
        ...(r.dedupKey ? { dedup_key: r.dedupKey } : {}),
        // Their inbox shows it while they cover (withoutOverCovers).
        ...(r.coverTo ? { created_by: `${COVER_ROW}${r.coverTo}` } : {}),
      }));
    const { error } = await supabase.from('scheduled_notifications').insert(shaped);
    // Migration 400 not applied yet: the row matters more than its key — write it without the two columns.
    if (error && isMissingColumn(error) && shaped.some((r) => 'object_id' in r || 'dedup_key' in r)) {
      const plain = await supabase.from('scheduled_notifications').insert(
        shaped.map(({ object_id: _o, dedup_key: _d, ...rest }: Record<string, unknown>) => rest),
      );
      return !plain?.error;
    }
    return !error;
  } catch (err) { noteSwallowed('push.persistNotifications', err); /* best-effort */ return false; }
}

/**
 * Notify one athlete about something a specific person (or the system) did —
 * persists a row to scheduled_notifications (audience_type='athlete') AND
 * sends the push, in one call, so every social-activity notification (like,
 * comment, follow, badge, coach reply) is durably visible in the in-app
 * Notification Center afterward, not just a fire-and-forget push that vanishes
 * the moment it's dismissed or missed. Both halves are independently
 * best-effort — a failure in one never blocks the other or the caller.
 */
interface NotifyAthleteBase {
  athleteId: string;
  /**
   * The recipient's language when the caller already has it (notifyAthletes reads a whole
   * fan-out's languages in one query). Omitted: notifyAthlete reads it itself, one query.
   */
  locale?: NotificationLocale;
  /** Free-text category for this row's `kind` column, e.g. 'like' | 'comment' | 'badge' | 'follow' | 'feedback_reply'. */
  kind: string;
  /** Who did this to the recipient — null for system-generated (e.g. a badge award). */
  actorAthleteId?: string | null;
  /** Do not write the actor on the inbox row, which would show their name and picture. Everything else that asks who it was still does. */
  hideActor?: boolean;
  /** They get it only because they cover for a coach: to this day (persistNotifications). */
  coverTo?: string | null;
  url: string;
  tag?: string;
  category?: NotificationCategory;
  /** Dropped only for whoever muted this one too (PushPayload.orCategory). */
  orCategory?: NotificationCategory;
  icon?: string;
  /** What the phone shows instead of `copy` while push_neutral_text is on; the inbox row keeps `copy` (neutral-push.ts). */
  pushCopy?: (locale: NotificationLocale) => { title: string; body: string };
  /** Hold this one over the receiver's quiet hours instead of dropping it: the id of the athlete it is about (quiet-deferred.ts asks again before it is sent). */
  holdOverQuiet?: string;
  /** d0112: what this is about + its dedup key, written on the inbox row (migration 400). Set by sendNotification. */
  objectId?: string | null;
  dedupKey?: string | null;
  /** Item 142: what has to be so still when a message that waited is sent (send-approval-still.ts). One that goes at once does not ask. */
  still?: Still;
  /** Item 142: a send to a group although its kind is not one (a staff message in a pack's chat). */
  groupSend?: boolean;
  /** Item 142: these are one send and one question, though each of them opens a page of their own. */
  sendKey?: string;
  /** Item 142: the week a plan message is about, for the question that holds it (Held.about). */
  about?: string;
  /** Item 142: whose record of "told of this week" (plan-builder/week-told.ts) is written once this one is released. `first`: it goes only to whoever was not told by then. */
  tells?: Tells;
  /** Item 142: each of these has words of its own. The owner is asked once about all of them, under this kind's name and with these words, which name nobody's workout. */
  askAs?: { kind: string; copy: (locale: NotificationLocale) => { title: string; body: string } };
  /** The phone alone: their inbox has this news already, by another message of the same send. */
  pushOnly?: true;
  /** Called right before anything leaves, a push or the inbox row: a throw before it means that this person got nothing. */
  onStart?: () => void;
}

/**
 * Either fixed strings, or a builder that gets the recipient's own notification
 * language. A union rather than two optional fields so a caller can't supply
 * both and leave it ambiguous which one wins.
 *
 * `title`/`body` is still the right choice when the text isn't ours to
 * translate — a coach's reply, an admin's announcement, a survey question. Use
 * `copy` for everything the app writes itself.
 */
export type NotifyAthleteOptions = NotifyAthleteBase &
  (
    | { title: string; body: string; copy?: never }
    | { copy: (locale: NotificationLocale) => { title: string; body: string }; title?: never; body?: never }
  );

/**
 * What one notifyAthlete call reached: the athlete's push subscriptions, and how many
 * accepted the push (null when the send itself failed, so nobody knows). A caller that
 * counts "sent" counts `delivered`, not the call.
 */
export interface NotifyResult {
  subscriptions: number;
  delivered: number | null;
  /** A device gave no answer, so the push may have arrived although `delivered` is 0. */
  unsure?: true;
  /** No device took it and the inbox row could not be written: this person knows nothing. */
  lost?: true;
  /** The actor gate stopped it before anything was tried: no push and no inbox row. Not a failure, so never `lost` too. */
  suppressed?: true;
  /** Item 142: it waits for the owner's approval. Not a failure: no push and no inbox row yet. */
  held?: true;
}

/** How many notifyAthlete calls one fan-out runs at once (same cap as feed/notify.ts). */
export const NOTIFY_FANOUT_CONCURRENCY = 10;

/**
 * notifyAthlete for many recipients: their languages in ONE query (instead of one read per
 * recipient that `copy` otherwise costs), then at most NOTIFY_FANOUT_CONCURRENCY sends in flight at a
 * time (a pool). Settled, in input order, so one failed send never stops the rest.
 * Q-083 gate finding (16.12): plan publish, plan_ready, podium and academy moments fanned
 * out one locale read per member with no concurrency cap.
 */
export async function notifyAthletes(list: NotifyAthleteOptions[]): Promise<PromiseSettledResult<NotifyResult>[]> {
  const need = [...new Set(list.filter((o) => o.copy && !o.locale).map((o) => o.athleteId))];
  const locales = need.length ? await localesForAthletes(need) : new Map<string, NotificationLocale>();
  // One read of the switch for the whole fan-out.
  const neutral = list.some((o) => o.pushCopy) && await pushNeutralTextOn();
  const withLocale = list.map((o) => (o.copy && !o.locale
    ? { ...o, locale: locales.get(o.athleteId) ?? DEFAULT_NOTIFICATION_LOCALE } : o));
  const waits = await holdTogether(withLocale);
  // A sliding pool, not waves of 10: one slow phone holds only its own slot.
  const out: PromiseSettledResult<NotifyResult>[] = new Array(withLocale.length);
  let next = 0;
  const worker = async () => {
    while (next < withLocale.length) {
      const i = next++;
      try { out[i] = { status: 'fulfilled', value: waits[i] ?? await notifyAthlete(withLocale[i], neutral) }; }
      catch (reason) { out[i] = { status: 'rejected', reason }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(NOTIFY_FANOUT_CONCURRENCY, withLocale.length) }, worker));
  return out;
}

function heldOne(opts: NotifyAthleteOptions): { part: HeldPart; text: Parameters<typeof holdParts>[3][number] } {
  const { copy, pushCopy, title: _t, body: _b, locale: _l, groupSend: _g, sendKey: _k, onStart: _s, askAs, ...o } = opts;
  const words = (l: NotificationLocale) => (copy ? copy(l) : { title: opts.title as string, body: opts.body as string });
  const he = words('he'), en = words('en');
  const other = (l: NotificationLocale, w: { title: string; body: string }) => { const p = pushCopy?.(l); return p && (p.title !== w.title || p.body !== w.body) ? { title: p.title, body: p.body } : undefined; };
  return {
    part: { t: 'one', o, he, en, ...(opts.sendKey ? { once: true as const } : {}), ...(pushCopy ? { phe: pushCopy('he'), pen: pushCopy('en') } : {}) },
    text: askAs ? { ...askAs.copy('he'), titleEn: askAs.copy('en').title, bodyEn: askAs.copy('en').body, ids: [opts.athleteId] }
      : { ...he, titleEn: en.title, bodyEn: en.body, lock: other('he', he), lockEn: other('en', en), ids: [opts.athleteId] },
  };
}

/** Item 142: of a fan-out, those that wait for the owner's approval, written down together. The answer has a place for each; undefined = send it. */
async function holdTogether(list: NotifyAthleteOptions[]): Promise<Array<NotifyResult | undefined>> {
  const out: Array<NotifyResult | undefined> = new Array(list.length).fill(undefined);
  const names = new Map<string, Promise<string | null>>();
  const groups = new Map<string, { name: string; url: string; at: number[]; held: Array<ReturnType<typeof heldOne>> }>();
  const one = async (o: NotifyAthleteOptions, i: number) => {
    const as = `${o.kind} ${!!o.groupSend}`;
    if (!names.has(as)) names.set(as, heldAs([o.kind], o.groupSend));
    const waitsAs = await names.get(as), name = waitsAs && (o.askAs?.kind ?? waitsAs);
    if (!name) return;
    if (await suppressedForActor(o.actorAthleteId, o.athleteId)) { out[i] = { subscriptions: 0, delivered: 0, suppressed: true }; return; }
    const url = o.sendKey ?? o.url, held = heldOne(o), key = `${name} ${url}`, g = groups.get(key) ?? { name, url, at: [], held: [] };
    g.at.push(i); g.held.push(held); groups.set(key, g);
  };
  for (let i = 0; i < list.length; i += NOTIFY_FANOUT_CONCURRENCY) {
    // One that fails here is left to notifyAthlete, which says so for that one person.
    await Promise.allSettled(list.slice(i, i + NOTIFY_FANOUT_CONCURRENCY).map((o, n) => one(o, i + n)));
  }
  for (const g of groups.values()) {
    const r: NotifyResult = await holdParts(g.name, g.url, g.held.map((x) => x.part), g.held.map((x) => x.text)).then(
      () => ({ subscriptions: 0, delivered: 0, held: true as const }), (err) => { noteSwallowed('push.notifyAthletes.approval', err); return { subscriptions: 0, delivered: 0, lost: true as const }; });
    for (const i of g.at) out[i] = r;
  }
  return out;
}

/** `neutral`: push_neutral_text, when the caller has read it already. */
export async function notifyAthlete(opts: NotifyAthleteOptions, neutral?: boolean): Promise<NotifyResult> {
  // A QA test account (migration 201) acting on someone else notifies nobody: no push,
  // no inbox row. What it does to itself, and anything with no actor, is untouched.
  // A pending (not-yet-approved) actor, likewise (#481/#482 follow-up).
  if (await suppressedForActor(opts.actorAthleteId, opts.athleteId)) return { subscriptions: 0, delivered: 0, suppressed: true };
  // Item 142: written down for the owner's approval instead of sent. Not written down = nobody knows of it.
  try {
    const waitsAs = await heldAs([opts.kind], opts.groupSend);
    if (waitsAs) { const h = heldOne(opts); await holdParts(waitsAs, opts.url, [h.part], [h.text]); return { subscriptions: 0, delivered: 0, held: true }; }
  } catch (err) { noteSwallowed('push.notifyAthlete.approval', err); return { subscriptions: 0, delivered: 0, lost: true }; }
  // It was to wait, and the switch went off meanwhile: whoever counts as told is recorded before it goes, never after, so a stop in between tells nobody twice.
  if (opts.tells && !isApproved()) return (await import('@/lib/plan-builder/week-told')).recordedFirst(createServerClient(), opts, () => sendToOne(opts, neutral));
  return sendToOne(opts, neutral);
}

async function sendToOne(opts: NotifyAthleteOptions, neutral?: boolean): Promise<NotifyResult> {
  // The recipient's language, resolved once and used for both the push and the
  // history row — they must agree, or opening the app would undo the setting.
  const { title, body } = opts.copy
    ? opts.copy(opts.locale ?? await notificationLocaleFor(opts.athleteId))
    : { title: opts.title, body: opts.body };
  // The phone's own words, when they differ from the row's.
  const shown = opts.pushCopy && (neutral ?? await pushNeutralTextOn())
    ? opts.pushCopy(opts.locale ?? await notificationLocaleFor(opts.athleteId)) : { title, body };

  // Send BEFORE persisting: computeUnreadCounts (inside sendPushToSubscriptions)
  // counts already-'sent' rows since last_seen_at and adds +1 for "the one being
  // delivered right now" — that +1 assumes this row isn't in the DB yet. Persisting
  // first would make the row match the same query, double-counting it and
  // inflating the OS app-icon badge by 1 on every call.
  let byAthlete: Record<string, number> | undefined;
  let subscriptions = 0;
  let unsure: string[] | undefined;
  try {
    const subs = await subscriptionsForAthletes([opts.athleteId]);
    subscriptions = subs.length;
    if (subs.length > 0) {
      ({ byAthlete, unsure } = await sendPushDetailed(subs, {
        kind: opts.kind,
        actorAthleteId: opts.actorAthleteId ?? null,
        ...shown,
        url: opts.url,
        tag: opts.tag,
        // B27: a caller that names no category gets the kind's own, so a kind on the map can't go out past its switch.
        category: opts.category ?? KIND_CATEGORY[opts.kind],
        ...(opts.orCategory ? { orCategory: opts.orCategory } : {}),
        ...(opts.icon ? { icon: opts.icon } : {}),
        ...(opts.holdOverQuiet ? { holdOverQuiet: opts.holdOverQuiet } : {}),
      }, ...(opts.onStart ? [opts.onStart] as const : [] as const)));
    } else {
      // No subscription at all: the row below is inbox-only by definition, and
      // saying so beats recording a phantom delivery.
      byAthlete = {};
      await recordDeliveries([{ nid: randomUUID(), athlete_id: opts.athleteId, subscription_id: null, kind: opts.kind ?? null, title: shown.title.slice(0, 120), accepted: false, error: 'no-device' }]);
    }
  } catch (err) { noteSwallowed('push.notifyAthlete', err); /* push is best-effort — leave byAthlete undefined (unknown) */ }

  opts.onStart?.();
  const stored = opts.pushOnly ? undefined : await persistNotifications([{
    athleteId: opts.athleteId,
    kind: opts.kind,
    actorAthleteId: opts.hideActor ? null : opts.actorAthleteId,
    title,
    body,
    url: opts.url,
    objectId: opts.objectId ?? null,
    dedupKey: opts.dedupKey ?? null,
    ...(opts.coverTo ? { coverTo: opts.coverTo } : {}),
  }], byAthlete);
  const delivered = byAthlete ? byAthlete[opts.athleteId] ?? 0 : null;
  return { subscriptions, delivered, ...(unsure?.length ? { unsure: true as const } : {}), ...(stored === false && !delivered ? { lost: true as const } : {}) };
}

/**
 * True when `actorAthleteId` is a test account and the recipient is somebody else.
 * Fails open (isTestAccount → false on a missing column or any error).
 */
export async function suppressedForTestActor(actorAthleteId: string | null | undefined, recipientId: string): Promise<boolean> {
  if (!actorAthleteId || actorAthleteId === recipientId) return false;
  try {
    return await isTestAccount(createServerClient(), actorAthleteId);
  } catch {
    return false;
  }
}

/**
 * The one actor gate every member-to-member notification goes through: true when
 * `actorAthleteId` is a QA test account (migration 201) or a pending runner (not yet
 * approved — same reading as requireSession, lib/auth/pending-athletes.ts), and the
 * recipient is somebody else. Both halves fail open.
 */
export async function suppressedForActor(actorAthleteId: string | null | undefined, recipientId: string): Promise<boolean> {
  if (!actorAthleteId || actorAthleteId === recipientId) return false;
  if (await suppressedForTestActor(actorAthleteId, recipientId)) return true;
  // U21 youth closed world (migration 414, F4): nothing passes between two athletes when either is youth
  // unless one side is staff. Fails closed.
  if ((await sameWorldRecipients(createServerClient(), actorAthleteId, [recipientId])).length === 0) return true;
  return pendingActorCached(actorAthleteId);
}

/**
 * isPendingActor with a few seconds of memory: notifyAthlete checks the actor and then
 * hands the same actor to sendPushDetailed, and a mention fans one actor out to many
 * recipients — one read, not one per hop. Short enough that an approval lands at once.
 */
const PENDING_ACTOR_TTL_MS = 5_000;
const pendingActorMemo = new Map<string, { at: number; pending: Promise<boolean> }>();
export function pendingActorCached(actorAthleteId: string): Promise<boolean> {
  const now = Date.now();
  const hit = pendingActorMemo.get(actorAthleteId);
  if (hit && now - hit.at < PENDING_ACTOR_TTL_MS) return hit.pending;
  if (pendingActorMemo.size > 500) pendingActorMemo.clear();
  const pending = (async () => {
    try { return await isPendingActor(createServerClient(), actorAthleteId); } catch { return false; }
  })();
  pendingActorMemo.set(actorAthleteId, { at: now, pending });
  return pending;
}
/** Tests only: forget the memo between cases. */
export function resetPendingActorMemo(): void { pendingActorMemo.clear(); }

/** Inbox rows minus those a pending actor would write into someone else's inbox. */
async function withoutPendingActorRows<T extends { athleteId: string; actorAthleteId?: string | null }>(rows: T[]): Promise<T[]> {
  const actors = [...new Set(rows.map((r) => r.actorAthleteId).filter((a): a is string => !!a))];
  if (actors.length === 0) return rows;
  const pending = new Set<string>();
  for (const a of actors) if (await pendingActorCached(a)) pending.add(a);
  if (pending.size === 0) return rows;
  return rows.filter((r) => !r.actorAthleteId || !pending.has(r.actorAthleteId) || r.actorAthleteId === r.athleteId);
}

/** All athlete ids of the club (for computing non-responders). Throws when they could not be read: not "an empty club". */
export async function allAthleteIds(): Promise<string[]> {
  const supabase = createServerClient();
  // Not the club's own admin account: it is not a runner (prefs.ts isClubAccount).
  const { data, error } = await readAllRows<{ id: string }>((from, to) => supabase.from('athletes').select('id').eq('coach_id', COACH_ID)
    .or(`role.is.null,role.neq.${CLUB_ACCOUNT_ROLE}`).order('id').range(from, to));
  if (error) throw error;
  return (data || []).map((a) => a.id);
}
