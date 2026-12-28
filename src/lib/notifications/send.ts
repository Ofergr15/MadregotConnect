import {
  computeMutedAthleteIds,
  localesForAthletes,
  notifyAthlete,
  persistNotifications,
  resolveAudience,
  sendPushDetailed,
  sendPushLocalized,
  subscriptionsForAthletes,
  suppressedForTestActor,
  type NotificationCategory,
  type PushPayload,
} from '@/lib/push';
import { notifyStaff } from '@/lib/notifications/staff';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';
import { ROUTED_KIND_KEYS, recipientsForKind } from '@/lib/notifications/routing';
import { quietDecision, readQuietHours } from '@/lib/notifications/quiet-hours';
import { alreadySentKeys, dedupKey, dedupWindowFor } from '@/lib/notifications/dedup';
import { DEFAULT_NOTIFICATION_LOCALE, type NotificationLocale } from '@/lib/notifications/locale';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { withSendName } from '@/lib/notifications/send-approval';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';

/** SC-3: a club / group / academy broadcast also writes an inbox row per recipient. Club scope, default off. */
export const BROADCAST_INBOX_FEATURE = 'notif_broadcast_inbox' as const;

/** Club-scope read of BROADCAST_INBOX_FEATURE; a failed read is OFF (push-only, the old behaviour). */
export async function broadcastInboxOn(): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([BROADCAST_INBOX_FEATURE]);
    if (failed) return false;
    return resolveClubScope(BROADCAST_INBOX_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

/**
 * sendNotification — the ONE front door for a notification (d0112, notifications module).
 *
 *   sendNotification(kind, recipients, payload)
 *
 * It decides WHO and WHETHER; the existing transports deliver:
 *   - members (an id list)  → lib/push.ts notifyAthlete per recipient: the inbox row + the push;
 *   - `{ routed: true }`    → lib/notifications/staff.ts notifyStaff: management kinds, recipients from
 *                             `notification_routing` (migration 099), the admin fallback when it has no rows;
 *   - `{ audience }`        → a club / group / academy broadcast: the push, plus (SC-3, flag notif_broadcast_inbox)
 *                             one inbox row per member the push was addressed to, same kind → same category.
 *                             Flag off: push-only (no inbox row), the shape the broadcast routes always had.
 *
 * The rules, each in one place and each unit-tested (src/__tests__/sendNotification.test.ts):
 *   1. Category from the KIND (prefs.ts KIND_CATEGORY), never from the caller — one map decides what a
 *      member's switch governs. A kind with no category is always sent (as today: approval, review_resolved).
 *   2. Per-member preferences: the transport's filterByCategory drops a member who muted the category
 *      (pushDecision below is that same rule, exported for the tests and for callers that want to know).
 *   3. Quiet hours: the transport's quietDecision — dropped / deferred / breaks through, per kind.
 *   4. No double push: with `objectId`, one (kind, objectId, recipient) per window (lib/notifications/dedup.ts,
 *      migration 400). Without it, nothing is deduplicated — exactly the old behaviour.
 *   5. Management kinds go through notification_routing: an explicit id list for a routed kind is NARROWED to
 *      the routed people (routing can only narrow, as the pain-report row says), never widened.
 *
 * EXACT mode (`payload.push`, d0112 `notif_unified_senders`): the senders that used to call the transport
 * directly (the composer and its scanner, the cron tick, events, surveys, race-live, day-session …) hand over
 * the push they always built and the devices / audience they always resolved, and get back exactly the
 * transport calls they made before — see sendExact below for the rules and the options that carry each
 * sender's special behaviour (one payload for all devices, quiet-hours exemption, skip-when-empty, inbox rows).
 *
 * Fails soft like every sender here: it never throws, so a notification can't fail the action behind it.
 */

export type NotificationRecipients =
  | readonly string[]
  | { routed: true; extraRecipientIds?: string[] }
  | { audience: 'all' | 'group' | 'academy'; id?: string | null };

type Copy = { title: string; body: string };

export type NotificationPayload = {
  /** Where a tap opens (a PWA path; the native app maps it, NotificationRoute.swift). */
  url: string;
  tag?: string;
  icon?: string;
  /** Who did it — null for the system. A QA test account's action notifies nobody else. */
  actorAthleteId?: string | null;
  /** Of an id list, who hears only because they cover for a coach, to which day (lib/academy/coach-cover-server.ts). */
  coverTo?: ReadonlyMap<string, string | null>;
  /** What it is about. Set → deduplicated per (kind, objectId, recipient) and stored on the row. */
  objectId?: string | null;
  /** Override the kind's dedup window (dedup.ts DEDUP_WINDOW_BY_KIND / 15 min). */
  dedupWindowMs?: number;
  /** The push only — no inbox row. Broadcasts are push-only unless notif_broadcast_inbox is on (SC-3). */
  pushOnly?: boolean;
} & (
  | { title: string; body: string; copy?: never }
  | { copy: (locale: NotificationLocale) => Copy; title?: never; body?: never }
);

/** The transport's own device rows (lib/push.ts SubRow) and inbox rows, by their call signatures. */
export type DeviceRows = Parameters<typeof sendPushLocalized>[0];
export type InboxRow = Parameters<typeof persistNotifications>[0][number];

/**
 * Exact mode's recipients: the devices the sender already resolved (its own filters — staff routing, RSVP
 * non-responders, story gates, followers — stay where they were), or an audience descriptor resolved here with
 * the same resolveAudience(type, id) call the broadcast senders made (`all` | `group` | `academy` | `athlete`).
 */
export type ExactRecipients =
  | { devices: DeviceRows }
  | { audience: string; id?: string | null };

/**
 * Exact mode's payload. Every field reproduces one thing a direct sender did; none of them is new behaviour.
 * There is deliberately no objectId: these kinds repeat legitimately (a recurring broadcast, a reminder per
 * team day, a milestone per runner) and each already has its own idempotency — the ledger row (`#ledger:`),
 * the claimed scheduled_notifications row, race_milestones — so dedup is OFF for all of them (never asked,
 * never suppresses). Moving one onto objectId dedup is a later, per-kind change.
 */
export interface ExactPayload {
  /** The push, as the sender built it for a locale. Sent as-is: no kind / category is stamped from `kind`. */
  push: (locale: NotificationLocale) => PushPayload;
  /** 'localized' (default): sendPushLocalized, one payload per recipient language. 'single': one payload for
   *  every device (sendPushDetailed, built once with the default locale) — the move check, the quiet re-send. */
  transport?: 'localized' | 'single';
  /** 'exempt': delivered inside the recipients' quiet hours (payload.deferred = true) — only the quiet-hours
   *  re-send, which IS the delivery the window held back. Default 'respect' = the transport's quiet rules. */
  quietHours?: 'respect' | 'exempt';
  /** No devices → no transport call at all (the senders that checked `subs.length` first). */
  skipEmptyPush?: boolean;
  /** `{ audience }`, for a sender that does not try again: goes on when some of the people's devices were not read. */
  someWillDo?: boolean;
  /** Called right before the first device is sent to (sendPushDetailed). */
  onStart?: () => void;
  /** Inbox rows written AFTER the push with its real per-athlete counts (persistNotifications(rows, byAthlete)).
   *  A function is called after the push, so reads it makes (the recipients' languages) keep their old order. */
  inbox?: { rows: readonly InboxRow[] | (() => Promise<readonly InboxRow[]> | readonly InboxRow[]) };
  objectId?: never;
  dedupWindowMs?: never;
}

export interface SendNotificationResult {
  mode: 'members' | 'routed' | 'broadcast' | 'exact';
  /** People it went to after routing and dedup. */
  recipients: number;
  /** Devices that accepted the push (0 when unknown). */
  sent: number;
  /** Skipped: already notified about this object inside the window. */
  deduped: number;
  /** Skipped: a routed kind's explicit recipient who isn't on the routing list. */
  notRouted: number;
  /** objectId was given but nothing durable was written (push-only / broadcast) — the next send can't see this one. */
  dedupUnrecorded: boolean;
  /** Exact mode: the transport's per-athlete device counts, as the direct call returned them. */
  byAthlete?: Record<string, number>;
}

/** The transports, injectable for the tests. */
export interface SendDeps {
  notifyAthlete: typeof notifyAthlete;
  notifyStaff: typeof notifyStaff;
  resolveAudience: typeof resolveAudience;
  subscriptionsForAthletes: typeof subscriptionsForAthletes;
  sendPushLocalized: typeof sendPushLocalized;
  sendPushDetailed: typeof sendPushDetailed;
  persistNotifications: typeof persistNotifications;
  suppressedForTestActor: typeof suppressedForTestActor;
  recipientsForKind: typeof recipientsForKind;
  alreadySentKeys: typeof alreadySentKeys;
  localesForAthletes: typeof localesForAthletes;
  broadcastInboxOn: () => Promise<boolean>;
  now: () => number;
}

// Arrows, resolved at call time: a module that imports this file (every former direct sender does) must not
// touch the transports at load — a test that mocks only part of lib/push would otherwise fail to import it.
const LIVE: SendDeps = {
  notifyAthlete: (...a) => notifyAthlete(...a),
  notifyStaff: (...a) => notifyStaff(...a),
  resolveAudience: (...a) => resolveAudience(...a),
  subscriptionsForAthletes: (...a) => subscriptionsForAthletes(...a),
  sendPushLocalized: (...a) => sendPushLocalized(...a),
  sendPushDetailed: (...a) => sendPushDetailed(...a),
  persistNotifications: (...a) => persistNotifications(...a),
  suppressedForTestActor: (...a) => suppressedForTestActor(...a),
  recipientsForKind: (...a) => recipientsForKind(...a),
  alreadySentKeys: (...a) => alreadySentKeys(...a),
  localesForAthletes: (...a) => localesForAthletes(...a),
  broadcastInboxOn: () => broadcastInboxOn(),
  now: () => Date.now(),
};

/** Rule 1: the category a kind is governed by (undefined = no switch governs it). */
export function categoryForKind(kind: string): NotificationCategory | undefined {
  return KIND_CATEGORY[kind];
}

/**
 * Rule 5: is this a management kind whose recipients come from notification_routing (routing.ts ROUTED_KINDS —
 * the kinds the Control Room screen configures)? A management-category kind that isn't on that list
 * (day_session_watch: the coach who sent the session) keeps its explicit recipient.
 */
export function isRoutedKind(kind: string): boolean {
  return ROUTED_KIND_KEYS.has(kind);
}

/**
 * Rules 2 + 3 for one member, as the transport decides them: 'muted' (their switch for this kind's category
 * is off — including the staff social-quiet baseline and the club account), else quiet hours ('quiet' =
 * dropped, 'defer' = re-sent when their window ends), else 'send'. The inbox row is written either way.
 */
export function pushDecision(
  kind: string,
  member: { id: string; role?: string | null; notification_prefs?: Record<string, unknown> | null },
  nowMs: number,
): 'send' | 'muted' | 'quiet' | 'defer' {
  const category = categoryForKind(kind);
  if (category) {
    const muted = computeMutedAthleteIds(
      [{ id: member.id, role: member.role ?? null, notification_prefs: (member.notification_prefs ?? null) as Record<string, boolean> | null }],
      category,
    );
    if (muted.has(member.id)) return 'muted';
  }
  const q = quietDecision(kind, readQuietHours(member.notification_prefs), nowMs);
  return q === 'drop' ? 'quiet' : q;
}

export interface MemberPlan {
  send: Array<{ id: string; key: string | null }>;
  deduped: string[];
  notRouted: string[];
}

/**
 * Rules 4 + 5 over an explicit recipient list. Pure: `routed` is notification_routing's answer for the kind
 * (null = no rows / unreadable → not narrowed), `alreadySent` the keys already on a row inside the window.
 */
export function planMemberSend(input: {
  kind: string;
  recipients: readonly string[];
  objectId?: string | null;
  routed: readonly string[] | null;
  alreadySent: ReadonlySet<string>;
}): MemberPlan {
  const ids = [...new Set(input.recipients.filter((id) => typeof id === 'string' && id.length > 0))];
  const plan: MemberPlan = { send: [], deduped: [], notRouted: [] };
  const routedSet = input.routed && isRoutedKind(input.kind) ? new Set(input.routed) : null;
  for (const id of ids) {
    if (routedSet && !routedSet.has(id)) { plan.notRouted.push(id); continue; }
    const key = dedupKey(input.kind, input.objectId, id);
    if (key && input.alreadySent.has(key)) { plan.deduped.push(id); continue; }
    plan.send.push({ id, key });
  }
  return plan;
}

function copyOf(payload: NotificationPayload): (locale: NotificationLocale) => Copy {
  if (payload.copy) return payload.copy;
  const fixed = { title: payload.title as string, body: payload.body as string };
  return () => fixed;
}

function pushFor(kind: string, payload: NotificationPayload, copy: Copy): PushPayload {
  const category = categoryForKind(kind);
  return {
    ...copy,
    url: payload.url,
    kind,
    ...(payload.tag ? { tag: payload.tag } : {}),
    ...(category ? { category } : {}),
    ...(payload.icon ? { icon: payload.icon } : {}),
    ...(payload.actorAthleteId ? { actorAthleteId: payload.actorAthleteId } : {}),
  };
}

const empty = (mode: SendNotificationResult['mode']): SendNotificationResult =>
  ({ mode, recipients: 0, sent: 0, deduped: 0, notRouted: 0, dedupUnrecorded: false });

/**
 * Exact mode. The transport calls are the ones the direct sender made, in the same order:
 *   1. `{ audience }` → resolveAudience(type, id ?? null); `{ devices }` → as given;
 *   2. unless skipEmptyPush and there are no devices: sendPushLocalized(devices, push) — or, 'single',
 *      sendPushDetailed(devices, push(default locale)); quietHours 'exempt' adds `deferred: true`;
 *   3. inbox → persistNotifications(rows, byAthlete).
 * Unlike the other modes it does NOT swallow a throw: the direct call didn't, and each sender's own
 * try/catch (a cron row marked failed, a 500, "best-effort") must see the same error it saw before.
 */
async function sendExact(
  kind: string,
  recipients: ExactRecipients,
  payload: ExactPayload,
  d: SendDeps,
): Promise<SendNotificationResult & { byAthlete: Record<string, number> }> {
  const devices = 'devices' in recipients
    ? recipients.devices
    : await d.resolveAudience(recipients.audience, recipients.id ?? null, ...(payload.someWillDo ? [{ someWillDo: true }] as const : [] as const));
  const exempt = payload.quietHours === 'exempt';
  const build = (locale: NotificationLocale): PushPayload => (exempt ? { ...payload.push(locale), deferred: true } : payload.push(locale));
  const started = payload.onStart ? [payload.onStart] as const : [] as const;
  let r: { sent: number; byAthlete: Record<string, number> } = { sent: 0, byAthlete: {} };
  if (!(payload.skipEmptyPush && devices.length === 0)) {
    // Item 142: known by the sender's kind, for a payload that names none.
    r = await withSendName(kind, () => (payload.transport === 'single'
      ? d.sendPushDetailed(devices, build(DEFAULT_NOTIFICATION_LOCALE), ...started)
      : d.sendPushLocalized(devices, build, ...started)));
  }
  if (payload.inbox) {
    const rows = typeof payload.inbox.rows === 'function' ? await payload.inbox.rows() : payload.inbox.rows;
    await d.persistNotifications([...rows], r.byAthlete);
  }
  console.info(`[notify] exact kind=${kind} devices=${devices.length} sent=${r.sent}${payload.inbox ? ' inbox' : ''}`);
  return {
    mode: 'exact',
    recipients: new Set(devices.map((s) => s.athlete_id)).size,
    sent: r.sent,
    deduped: 0,
    notRouted: 0,
    dedupUnrecorded: false,
    byAthlete: r.byAthlete,
  };
}

export function sendNotification(
  kind: string,
  recipients: ExactRecipients,
  payload: ExactPayload,
  deps?: Partial<SendDeps>,
): Promise<SendNotificationResult & { byAthlete: Record<string, number> }>;
export function sendNotification(
  kind: string,
  recipients: NotificationRecipients,
  payload: NotificationPayload,
  deps?: Partial<SendDeps>,
): Promise<SendNotificationResult>;
export async function sendNotification(
  kind: string,
  recipients: NotificationRecipients | ExactRecipients,
  payload: NotificationPayload | ExactPayload,
  deps: Partial<SendDeps> = {},
): Promise<SendNotificationResult> {
  const d: SendDeps = { ...LIVE, ...deps };
  if ('push' in payload && typeof payload.push === 'function') return sendExact(kind, recipients as ExactRecipients, payload, d);
  return sendRouted(kind, recipients as NotificationRecipients, payload as NotificationPayload, d);
}

async function sendRouted(
  kind: string,
  recipients: NotificationRecipients,
  payload: NotificationPayload,
  d: SendDeps,
): Promise<SendNotificationResult> {
  const copy = copyOf(payload);
  const keyed = !!(payload.objectId && String(payload.objectId).trim());

  // ── club / group / academy broadcast: the push as the broadcast routes always sent it; SC-3 adds the inbox ──
  if (!Array.isArray(recipients) && 'audience' in recipients) {
    const out = empty('broadcast');
    try {
      // Nobody sends this one again, so it goes to whom it can.
      const subs = await d.resolveAudience(recipients.audience, recipients.id ?? null, { someWillDo: true });
      const r = await d.sendPushLocalized(subs, (locale) => pushFor(kind, payload, copy(locale)));
      out.recipients = Object.keys(r.byAthlete).length;
      out.sent = r.sent;
      // SC-3: one inbox row per member the push was addressed to — exactly the resolved audience's devices'
      // owners, never anyone else — under the same kind, so the inbox reads the push's category.
      if (!payload.pushOnly && (await d.broadcastInboxOn())) {
        const ids = [...new Set(subs.map((s) => s.athlete_id).filter((id): id is string => !!id))];
        if (ids.length > 0) {
          const locales = await d.localesForAthletes(ids);
          await d.persistNotifications(ids.map((athleteId) => {
            const c = copy(locales.get(athleteId) ?? DEFAULT_NOTIFICATION_LOCALE);
            return { athleteId, kind, actorAthleteId: payload.actorAthleteId ?? null, title: c.title, body: c.body, url: payload.url };
          }), r.byAthlete);
        }
      }
    } catch (err) { noteSwallowed('notifications.send.broadcast', err); }
    out.dedupUnrecorded = keyed;
    return out;
  }

  // ── management: notification_routing decides who ──
  if (!Array.isArray(recipients) && 'routed' in recipients) {
    const out = empty('routed');
    try {
      const r = await d.notifyStaff({
        kind,
        url: payload.url,
        tag: payload.tag ?? kind,
        category: categoryForKind(kind) ?? 'management',
        actorAthleteId: payload.actorAthleteId ?? null,
        copy,
        ...(payload.icon ? { icon: payload.icon } : {}),
        ...(payload.pushOnly ? { pushOnly: true } : {}),
        ...(recipients.extraRecipientIds?.length ? { extraRecipientIds: recipients.extraRecipientIds } : {}),
        ...(keyed ? { objectId: payload.objectId, dedupWindowMs: payload.dedupWindowMs, now: d.now() } : {}),
      });
      out.recipients = r.recipients;
      out.sent = r.sent;
      out.deduped = r.deduped ?? 0;
    } catch (err) { noteSwallowed('notifications.send.routed', err); }
    out.dedupUnrecorded = keyed && !!payload.pushOnly;
    return out;
  }

  // ── members ──
  const out = empty('members');
  try {
    const list = recipients as readonly string[];
    const routed = isRoutedKind(kind) ? await d.recipientsForKind(kind) : null;
    let alreadySent: Set<string> = new Set();
    if (keyed) {
      const since = new Date(d.now() - dedupWindowFor(kind, payload.dedupWindowMs)).toISOString();
      alreadySent = await d.alreadySentKeys(list.map((id) => dedupKey(kind, payload.objectId, id) ?? ''), since);
    }
    const plan = planMemberSend({ kind, recipients: list, objectId: payload.objectId, routed, alreadySent });
    out.deduped = plan.deduped.length;
    out.notRouted = plan.notRouted.length;

    if (payload.pushOnly) {
      let ids = plan.send.map((p) => p.id);
      if (payload.actorAthleteId) {
        const keep = await Promise.all(ids.map(async (id) => !(await d.suppressedForTestActor(payload.actorAthleteId, id))));
        ids = ids.filter((_, i) => keep[i]);
      }
      if (ids.length === 0) return out;
      const subs = await d.subscriptionsForAthletes(ids);
      const r = await d.sendPushLocalized(subs, (locale) => pushFor(kind, payload, copy(locale)));
      out.recipients = ids.length;
      out.sent = r.sent;
      out.dedupUnrecorded = keyed;
      return out;
    }

    const category = categoryForKind(kind);
    // In small waves: each notifyAthlete is a handful of reads, and a share to a whole pack is ~30 people.
    for (let i = 0; i < plan.send.length; i += 10) {
      const wave = plan.send.slice(i, i + 10);
      const results = await Promise.all(wave.map((p) => d.notifyAthlete({
        athleteId: p.id,
        kind,
        actorAthleteId: payload.actorAthleteId ?? null,
        url: payload.url,
        ...(payload.tag ? { tag: payload.tag } : {}),
        ...(payload.coverTo?.has(p.id) ? { coverTo: payload.coverTo.get(p.id) } : {}),
        ...(category ? { category } : {}),
        ...(payload.icon ? { icon: payload.icon } : {}),
        objectId: keyed ? payload.objectId : null,
        dedupKey: p.key,
        copy,
      })));
      for (const r of results) out.sent += r.delivered ?? 0;
    }
    out.recipients = plan.send.length;
  } catch (err) { noteSwallowed('notifications.send.members', err); }
  return out;
}
