import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { msg } from '@/lib/notifications/catalog';
import { neutralReportCopy, type PushCopy } from '@/lib/notifications/copy';

/**
 * push_neutral_text: what a locked phone shows for the kinds whose text says a pain, an injury, a pulse, a sleep, a debt or
 * a sum. A sender hands it over as `pushCopy`, beside its `copy`: while the switch is on the phone gets `pushCopy`, and the
 * inbox row is written with `copy` either way. Same people, same link. Off, or not read = `copy` on both, as before.
 *
 * The words say what kind of message it is, and where the rest is: the page a tap opens when it shows the detail, else the
 * inbox (its screen is called "התראות" in the app and on the web; "הודעות" is where staff write one).
 */
export const PUSH_NEUTRAL_TEXT_FEATURE = 'push_neutral_text' as const;

/** The club row only. */
export async function pushNeutralTextOn(db?: SupabaseClient): Promise<boolean> {
  try {
    const rows = await enablementRows(PUSH_NEUTRAL_TEXT_FEATURE, db as never);
    return !!rows && resolveClubScope(PUSH_NEUTRAL_TEXT_FEATURE, rows);
  } catch {
    return false;
  }
}

/** A pain the tap does not show: the conversation with the trainee, or the list. */
export function neutralFeedbackCopy(locale: unknown, p: { name: string }): PushCopy {
  return { title: msg(locale, 'neutral.feedback.title'), body: msg(locale, 'neutral.feedback.body', p) };
}
export function neutralAvailabilityCopy(locale: unknown, p: { name: string }): PushCopy {
  return { title: msg(locale, 'neutral.availability.title'), body: msg(locale, 'neutral.about', p) };
}
export function neutralStoreOrderCopy(locale: unknown, p: { name: string | null | undefined; items: number }): PushCopy {
  return {
    title: msg(locale, 'neutral.store.title'),
    body: msg(locale, 'neutral.store.body', { name: (p.name || '').trim() || msg(locale, 'neutral.store.someone'), items: p.items }),
  };
}
export function neutralPaymentCopy(locale: unknown): PushCopy {
  return { title: msg(locale, 'neutral.payment.title'), body: msg(locale, 'neutral.inInbox') };
}
/** The tap opens the report itself. */
export function neutralPainReportCopy(locale: unknown, p: { name: string }): PushCopy {
  return { title: msg(locale, 'neutral.report.title'), body: msg(locale, 'neutral.report.body', p) };
}
export function neutralNoCheckinCopy(locale: unknown, p: { name: string }): PushCopy {
  return { title: msg(locale, 'neutral.noCheckin.title'), body: msg(locale, 'neutral.noCheckin.body', p) };
}

export type NeutralPodium =
  | { kind: 'round'; round: string; until: string }
  | { kind: 'locked'; round: string; orders: number; items: number }
  | { kind: 'approval'; name: string }
  | { kind: 'approved' | 'rejected' | 'edited' | 'orderedFor' | 'delivered'; actor?: string | null };
export function neutralPodiumCopy(locale: unknown, p: NeutralPodium): PushCopy {
  const rest = msg(locale, 'neutral.inInbox');
  switch (p.kind) {
    case 'round': return { title: msg(locale, 'podium.open.title', { round: p.round }), body: msg(locale, 'neutral.podium.round', { until: p.until }) };
    case 'locked': return { title: msg(locale, 'podium.locked.title', { round: p.round }), body: msg(locale, 'neutral.podium.locked', { orders: p.orders, items: p.items }) };
    case 'approval': return { title: msg(locale, 'neutral.podium.approval'), body: msg(locale, 'neutral.about', { name: p.name }) };
    case 'rejected': return { title: msg(locale, 'neutral.podium.answer'), body: rest };
    case 'orderedFor': return { title: msg(locale, 'podium.orderedFor.title', { actor: (p.actor || '').trim() || msg(locale, 'podium.club') }), body: rest };
    default: return { title: msg(locale, `podium.${p.kind}.title`), body: rest };
  }
}

/**
 * A push held over the night carries the text it was held with: neutral, when the switch was on by then. One held before
 * that says "pain" (only pain alerts are held with such words): it is sent as the report nobody is named in.
 */
export function neutralHeldCopy(createdBy: string | null | undefined, held: PushCopy): PushCopy {
  if (!/^quiet:(feedback_alert|pain_report|pain_no_checkin)$/.test(createdBy ?? '')) return held;
  const text = `${held.title} ${held.body}`;
  if (text.includes('כאב')) return neutralReportCopy('he');
  return /\bpain\b/i.test(text) ? neutralReportCopy('en') : held;
}
