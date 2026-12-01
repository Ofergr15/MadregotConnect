import {
  computeMutedAthleteIds,
  notifyAthlete,
  resolveAudience,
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
import type { NotificationLocale } from '@/lib/notifications/locale';
import { noteSwallowed } from '@/lib/errors/swallowed';

/**
 * sendNotification — the ONE front door for a notification (d0112, notifications module).
 *
 *   sendNotification(kind, recipients, payload)
 *
 * It decides WHO and WHETHER; the existing transports deliver:
 *   - members (an id list)  → lib/push.ts notifyAthlete per recipient: the inbox row + the push;
 *   - `{ routed: true }`    → lib/notifications/staff.ts notifyStaff: management kinds, recipients from
 *                             `notification_routing` (migration 099), the admin fallback when it has no rows;
 *   - `{ audience }`        → a club / group / academy broadcast, push-only (no inbox row), the shape the
 *                             broadcast routes always had.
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
  /** What it is about. Set → deduplicated per (kind, objectId, recipient) and stored on the row. */
  objectId?: string | null;
  /** Override the kind's dedup window (dedup.ts DEDUP_WINDOW_BY_KIND / 15 min). */
  dedupWindowMs?: number;
  /** The push only — no inbox row. Broadcasts are always push-only. */
  pushOnly?: boolean;
} & (
  | { title: string; body: string; copy?: never }
  | { copy: (locale: NotificationLocale) => Copy; title?: never; body?: never }
);

export interface SendNotificationResult {
  mode: 'members' | 'routed' | 'broadcast';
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
}

/** The transports, injectable for the tests. */
export interface SendDeps {
  notifyAthlete: typeof notifyAthlete;
  notifyStaff: typeof notifyStaff;
  resolveAudience: typeof resolveAudience;
  subscriptionsForAthletes: typeof subscriptionsForAthletes;
  sendPushLocalized: typeof sendPushLocalized;
  suppressedForTestActor: typeof suppressedForTestActor;
  recipientsForKind: typeof recipientsForKind;
  alreadySentKeys: typeof alreadySentKeys;
  now: () => number;
}

const LIVE: SendDeps = {
  notifyAthlete,
  notifyStaff,
  resolveAudience,
  subscriptionsForAthletes,
  sendPushLocalized,
  suppressedForTestActor,
  recipientsForKind,
  alreadySentKeys,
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

export async function sendNotification(
  kind: string,
  recipients: NotificationRecipients,
  payload: NotificationPayload,
  deps: Partial<SendDeps> = {},
): Promise<SendNotificationResult> {
  const d: SendDeps = { ...LIVE, ...deps };
  const copy = copyOf(payload);
  const keyed = !!(payload.objectId && String(payload.objectId).trim());

  // ── club / group / academy broadcast: push-only, as the broadcast routes always were ──
  if (!Array.isArray(recipients) && 'audience' in recipients) {
    const out = empty('broadcast');
    try {
      const subs = await d.resolveAudience(recipients.audience, recipients.id ?? null);
      const r = await d.sendPushLocalized(subs, (locale) => pushFor(kind, payload, copy(locale)));
      out.recipients = Object.keys(r.byAthlete).length;
      out.sent = r.sent;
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
