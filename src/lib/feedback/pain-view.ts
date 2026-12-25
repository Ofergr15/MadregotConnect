// What a staff answer looks like for somebody who may not see a runner's pain (the rule itself:
// staffMaySeePain in ./pain, read for many runners by painEyes in ./pain-server). Pure.
//
// `painHidden: true` goes on EVERY runner out of the caller's reach, whether they reported or not:
// set only on those who did, it would itself say who reported. A reader that does not know the key
// sees the shape it already accepts, null or a missing row, and never a "no pain".

import { attentionRank, compareAttention } from '@/lib/coach/attention';
import type { RosterPayload, RosterRunner } from '@/lib/coach/roster-server';

export type Sees = (athleteId: string | null | undefined) => boolean;

/** App builds before `painHidden` print "אין דיווח כאב" over a last feedback with no pain and no text, so it is never sent without one. */
export const PAIN_HIDDEN_NOTICE = 'דיווחי כאב מוצגים רק למי שמאמנים את הרץ ולהנהלה.';

/** In place of the last feedback when it was not read. App builds that do not know `unread` print "nothing was written in 60 days" over a missing one, so it is never sent as missing. */
export const FEEDBACK_UNREAD_NOTICE = 'המשוב האחרון לא נקרא כרגע. כדאי לנסות שוב.';

/** A runner's own words, for a reader who may not see their pain: nothing of them when they came with a pain, and always the notice, so neither case reads as "no pain". */
export const commentWithNotice = (f: { pain?: boolean | null; comment?: string | null } | null | undefined): string =>
  [f?.pain ? null : f?.comment?.trim(), PAIN_HIDDEN_NOTICE].filter(Boolean).join('\n');

export function runnerWithoutPain(r: RosterRunner): RosterRunner {
  // Nor what kind of break they are on: it may be an illness.
  const { breakType: _kind, ...known } = r;
  const kept = { ...known, pain: null, painHidden: true };
  // The rank is 4-5 for pain alone: left as it was, it would say what the field no longer does.
  return { ...kept, attention: attentionRank(kept) };
}

/** The shared (cached) roster is never changed: each caller gets a copy, sorted again without what they may not see. */
export function rosterFor(roster: RosterPayload, sees: Sees): RosterPayload {
  if (roster.runners.every((r) => sees(r.id))) return roster;
  return { ...roster, runners: roster.runners.map((r) => (sees(r.id) ? r : runnerWithoutPain(r))).sort(compareAttention) };
}

export interface PulseAttentionRow {
  athleteId: string; reasons: string[]; painTimes: number; painDetail: string | null; when: string; priority: number;
}
interface PulsePayload<A extends PulseAttentionRow> { attention: A[]; celebrate: unknown[]; counts: { attention: number; celebrate: number; pain: number } }

/** repeat pain > pain > wants-feedback > very hard. */
export const pulsePriority = (reasons: string[], painTimes: number) =>
  (painTimes >= 2 ? 4 : reasons.includes('pain') ? 3 : reasons.includes('wants') ? 2 : 1);

/** A row that was only about pain goes; one that also asked for a word, or ran very hard, stays for that. */
export function pulseFor<A extends PulseAttentionRow, P extends PulsePayload<A>>(pulse: P, sees: Sees): P {
  const attention = pulse.attention.flatMap((a) => {
    if (sees(a.athleteId)) return [a];
    const reasons = a.reasons.filter((r) => r !== 'pain');
    return reasons.length ? [{ ...a, reasons, painTimes: 0, painDetail: null, painHidden: true, priority: pulsePriority(reasons, 0) }] : [];
  }).sort((a, b) => b.priority - a.priority || (b.when || '').localeCompare(a.when || ''));
  return { ...pulse, attention, counts: { ...pulse.counts, attention: attention.length, pain: attention.filter((a) => a.reasons.includes('pain')).length } };
}

/**
 * One post-run answer. The pain goes from every row of a runner out of reach. In a row that HAD
 * pain the free text goes too, because it is about it: the comment, the thread and the reply.
 * `coachReplyAt` stays, with the last staff message counted in, so an answered row does not read
 * as still waiting (lib/feedback/waiting).
 */
export function feedbackWithoutPain<T extends {
  pain?: boolean | null; painDetail?: unknown; comment?: unknown; coachReply?: unknown; coachReplyAt?: string | null;
  messages: Array<{ createdAt: string; fromStaff?: boolean }>;
}>(f: T): T & { painHidden: true } {
  const row = { ...f, pain: null, painDetail: null, painHidden: true as const };
  if (f.pain !== true) return row;
  const answered = [f.coachReplyAt, ...f.messages.filter((m) => m.fromStaff).map((m) => m.createdAt)].filter((x): x is string => !!x).sort().at(-1);
  return { ...row, comment: null, coachReply: null, coachReplyAt: answered ?? null, messages: [] };
}
