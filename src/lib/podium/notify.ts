import { ASK_AHEAD_MS, askTimed, asksAhead, sendApprovalOn, isStopped, stopsBefore } from '@/lib/notifications/send-approval';
import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyAthlete, notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { notifyStaff } from '@/lib/notifications/staff';
import { INTL_LOCALE, catalogLocale, podiumApprovalCopy, podiumDeliveredCopy, podiumLockedCopy, podiumOpenCopy, podiumReminderCopy, podiumUpdateCopy } from '@/lib/notifications/catalog';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { neutralPodiumCopy } from '@/lib/notifications/neutral-push';
import { REMIND_HOURS, itemCount, orderTotal, roundState, type PodiumProduct, type PodiumRound, budgetOf } from '@/lib/podium/model';
import { audienceOf, loadOrders, loadProducts, toRound } from '@/lib/podium/server';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Db = SupabaseClient<any, any, any>;

export const PODIUM_URL = '/dashboard/store/podium';
export const PODIUM_ADMIN_URL = '/dashboard/store/podium/admin';

/** The lock time in the recipient's language (Hebrew: exactly the format the pushes always had). */
const when = (iso: string, locale: NotificationLocale = 'he') => new Intl.DateTimeFormat(INTL_LOCALE[catalogLocale(locale)], { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const shekel = (n: number) => `₪${Math.round(n)}`;

/**
 * The round's three pushes, from cron/tick: "the order is open" to the round's audience when it opens,
 * "closes tomorrow" to whoever hasn't sent REMIND_HOURS before the lock, and "closed — N orders"
 * to staff at the lock. The notified_* columns are the ledger: each goes out once (per person, for "open"). Returns what fired.
 */
export async function runPodiumPushes(db: Db, now = new Date()): Promise<string[]> {
  const { data, error } = await db.from('podium_rounds').select('*').is('sent_at', null)
    .gte('locks_at', new Date(now.getTime() - 6 * 3600_000).toISOString());
  if (error || !data?.length) return [];
  const fired: string[] = [];
  for (const r of data as any[]) {
    const round: PodiumRound = toRound(r);
    const state = roundState(round, now);
    const stamp = async (col: string) => {
      // Claim first, so two ticks never both send: only the one that flips NULL proceeds.
      const { data: got } = await db.from('podium_rounds').update({ [col]: now.toISOString() }).eq('id', round.id).is(col, null).select('id');
      return !!got?.length;
    };
    // "It's open": to everyone in the audience not told yet — unless the admin turned the automatic
    // send off for this round (then only the ניהול button sends it).
    if (state === 'open' && r.auto_notify !== false) {
      const n = await sendOpenPush(db, round, r);
      if (n) fired.push(`podiumOpen → ${n}`);
    }
    const remindAt = new Date(round.locksAt).getTime() - REMIND_HOURS * 3600_000;
    // Item 142: with the owner's approval on, asked an hour ahead, and stamped only once it was answered.
    const say = state === 'open' && !r.notified_remind_at && now.getTime() >= remindAt - ASK_AHEAD_MS
      ? await askReminder(db, round, remindAt, now.getTime()) : null;
    if (say !== 'wait' && state === 'open' && now.getTime() >= remindAt && !r.notified_remind_at) {
      if (say === 'drop') {
        if (await stamp('notified_remind_at')) fired.push('podiumRemind → not approved');
        continue;
      }
      // Read before it is marked as sent: a read that failed after the mark meant that nobody was ever reminded.
      const [core, orders] = await Promise.all([audienceOf(db, round), loadOrders(db, round.id)]);
      if (!(await stamp('notified_remind_at'))) continue;
      const sent = new Set(orders.filter((o) => o.submittedAt).map((o) => o.athleteId));
      const drafts = new Set(orders.filter((o) => !o.submittedAt && itemCount(o.items) > 0).map((o) => o.athleteId));
      const due = core.filter((a) => !sent.has(a.id));
      const send = () => notifyAthletes(due.map((a): NotifyAthleteOptions => ({
        athleteId: a.id, kind: 'podium_reminder', url: PODIUM_URL, tag: `podium-remind-${round.id}`, category: 'news',
        copy: (locale) => podiumReminderCopy(locale, { round: round.title, until: when(round.locksAt, locale), hasDraft: drafts.has(a.id) }),
      })));
      if (say) await say(send, () => null); else await send();
      fired.push(`podiumRemind → ${due.length}`);
    }
    if (state === 'locked' && !r.notified_lock_at) {
      const [orders, products] = await Promise.all([loadOrders(db, round.id), loadProducts(db)]);
      if (!(await stamp('notified_lock_at'))) continue;
      const sent = orders.filter((o) => o.submittedAt);
      const items = sent.reduce((s, o) => s + itemCount(o.items), 0);
      const total = sent.reduce((s, o) => s + orderTotal(o.items, products), 0);
      const over = sent.filter((o) => orderTotal(o.items, products) > budgetOf(round, o)).length;
      await notifyStaff({
        kind: 'podium_locked', url: PODIUM_ADMIN_URL, tag: `podium-lock-${round.id}`, category: 'management',
        copy: (locale) => podiumLockedCopy(locale, { round: round.title, orders: sent.length, items, total: shekel(total), over }),
        pushCopy: (locale) => neutralPodiumCopy(locale, { kind: 'locked', round: round.title, orders: sent.length, items }),
      });
      fired.push(`podiumLocked → ${sent.length}`);
    }
  }
  return fired;
}

/** The owner's answer about "closes tomorrow": both of its wordings are one question. An early look that can't be made waits for the next run. */
async function askReminder(db: Db, round: PodiumRound, remindAt: number, now: number): ReturnType<typeof askTimed> {
  if (now < remindAt && !(await asksAhead())) return 'wait';
  try {
    if (!(await sendApprovalOn())) return isStopped(await stopsBefore(now), `podium-remind:${round.id}`) ? 'drop' : null;
    const [core, orders] = await Promise.all([audienceOf(db, round), loadOrders(db, round.id)]);
    const sent = new Set(orders.filter((o) => o.submittedAt).map((o) => o.athleteId));
    const drafts = new Set(orders.filter((o) => !o.submittedAt && itemCount(o.items) > 0).map((o) => o.athleteId));
    const words = (l: NotificationLocale, hasDraft: boolean) => podiumReminderCopy(l, { round: round.title, until: when(round.locksAt, l), hasDraft });
    return await askTimed(db, {
      group: `podium-remind:${round.id}`, kind: 'podium_reminder', dueAt: remindAt, rule: 'not ordered',
      texts: [false, true].map((d) => ({ ...words('he', d), titleEn: words('en', d).title, bodyEn: words('en', d).body, ids: core.filter((a) => !sent.has(a.id) && drafts.has(a.id) === d).map((a) => a.id) })),
    }, now);
  } catch (err) { console.error('[podium] the reminder waits, its approval was not read:', errorCode(err)); return 'wait'; }
}

/**
 * The "it's open" wording: the admin's own text when set (sent as written, in any language),
 * else the default in the recipient's language. Without a locale it is the Hebrew default —
 * what the admin screens preview.
 */
export function openCopy(round: PodiumRound, r: { notify_title?: string | null; notify_body?: string | null }, locale: NotificationLocale = 'he') {
  const def = podiumOpenCopy(locale, { round: round.title, budget: shekel(round.budget), until: when(round.locksAt, locale) });
  return {
    title: r.notify_title?.trim() || def.title,
    body: r.notify_body?.trim() || def.body,
  };
}

/** The same push on a locked phone while push_neutral_text is on: no budget, and not the admin's own text, which may name one. */
export const openPushCopy = (round: PodiumRound) => (locale: NotificationLocale) =>
  neutralPodiumCopy(locale, { kind: 'round', round: round.title, until: when(round.locksAt, locale) });

/**
 * Send "it's open" to the round's audience. By default only to whoever hasn't had it (the
 * per-person ledger, written before the send so two senders never double); `again` sends to
 * everyone in the audience once more. Returns how many it went to.
 */
export async function sendOpenPush(db: Db, round: PodiumRound, r: any, opts: { again?: boolean; only?: string[] } = {}): Promise<number> {
  const toldList: string[] = r.notified_open_ids ?? [];
  const told = new Set<string>(toldList);
  const audience = await audienceOf(db, round);
  // `only`: one person (or a few) by hand — e.g. a runner just added to the core (Ofer 10-27).
  // Still only people the round is open to; sent even if they've had it before.
  const due = opts.only ? audience.filter((a) => opts.only!.includes(a.id))
    : opts.again ? audience : audience.filter((a) => !told.has(a.id));
  if (!due.length) return 0;
  const next = [...new Set([...toldList, ...due.map((a) => a.id)])];
  const { data: got } = await db.from('podium_rounds').update({ notified_open_ids: next })
    .eq('id', round.id).filter('notified_open_ids', 'eq', `{${toldList.join(',')}}`).select('id');
  if (!got?.length) return 0;
  await notifyAthletes(due.map((a): NotifyAthleteOptions => ({
    athleteId: a.id, kind: 'podium_round', url: PODIUM_URL, tag: `podium-open-${round.id}`, category: 'news',
    copy: (locale) => openCopy(round, r, locale),
    pushCopy: openPushCopy(round),
  })));
  return due.length;
}

/** A runner sent an order over the budget: the staff are asked. */
export async function askApproval(opts: { round: PodiumRound; athleteId: string; name: string; total: number; orderId: string }) {
  await notifyStaff({
    kind: 'podium_approval', url: `${PODIUM_ADMIN_URL}?order=${opts.orderId}`, tag: `podium-approval-${opts.orderId}`, category: 'management',
    actorAthleteId: opts.athleteId,
    copy: (locale) => podiumApprovalCopy(locale, {
      name: opts.name, total: shekel(opts.total), budget: shekel(opts.round.budget), diff: shekel(opts.total - opts.round.budget),
    }),
    pushCopy: (locale) => neutralPodiumCopy(locale, { kind: 'approval', name: opts.name }),
  });
}

/** The answer to the runner, and an admin's edit of their order. */
export async function tellRunner(opts: { athleteId: string; kind: 'approved' | 'rejected' | 'edited' | 'orderedFor'; round: PodiumRound; total: number; actorId: string | null; actorName?: string }) {
  const budget = budgetOf(opts.round, null, opts.athleteId);
  const over = Math.max(0, opts.total - budget);
  // orderedFor: someone allowed to order for others filled it (Ofer, 10-29): who, and what it comes to.
  await notifyAthlete({
    athleteId: opts.athleteId, kind: 'podium_update', url: PODIUM_URL, tag: `podium-${opts.kind}-${opts.round.id}`, category: 'news', actorAthleteId: opts.actorId,
    copy: (locale) => podiumUpdateCopy(locale, { kind: opts.kind, total: shekel(opts.total), budget: shekel(budget), over: over > 0 ? shekel(over) : null, actor: opts.actorName }),
    pushCopy: (locale) => neutralPodiumCopy(locale, { kind: opts.kind, actor: opts.actorName }),
  });
}

/** Handed over: what they got, what didn't arrive, and what to transfer now (recomputed on what they got). */
export async function tellDelivered(opts: { athleteId: string; round: PodiumRound; share: import('@/lib/podium/receive').Share; actorId: string | null }) {
  const { share } = opts;
  const got = Object.values(share.got).reduce((a, b) => a + b, 0);
  const ordered = got + Object.values(share.missing).reduce((a, b) => a + b, 0);
  await notifyAthlete({
    athleteId: opts.athleteId, kind: 'podium_update', url: PODIUM_URL, tag: `podium-delivered-${opts.round.id}`, category: 'news', actorAthleteId: opts.actorId,
    copy: (locale) => podiumDeliveredCopy(locale, { got, ordered, missingValue: shekel(share.missingValue), owes: share.owes > 0 ? shekel(share.owes) : null }),
    pushCopy: (locale) => neutralPodiumCopy(locale, { kind: 'delivered' }),
  });
}

export type { PodiumProduct };
