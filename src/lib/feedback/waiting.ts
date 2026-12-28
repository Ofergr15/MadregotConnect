/**
 * "מחכים לך" — which post-workout feedback is still waiting for a coach (mockup
 * coach-feedback-mockup.html, Ofer 2026-10-19). 17 answers that called for one had
 * none: Eylon reported pain six times. One definition for the tab, the cards and the
 * dot on "ניהול" (api/staff/attention), so the three never disagree.
 *
 * Waiting = it asked for an answer (pain, a request for feedback, or a comment) and no
 * coach has answered since: no reply, no staff message in its thread, not marked
 * handled (coach_reply_at with no text — "טופל בלי הודעה"). A runner writing again in
 * the thread after the answer makes it wait again.
 */

import { dayReportOf } from './day-report';

/** How far back the tab and the dot look. Older unanswered feedback is history. */
export const WAITING_DAYS = 60;

export interface FeedbackLike {
  id: string;
  athleteId: string;
  /** Its run's number; null = about no run. Left out = not read. */
  activityId?: number | null;
  createdAt: string;
  pain: boolean | null;
  painDetail?: string | null;
  wantsFeedback: boolean | null;
  comment: string | null;
  coachReplyAt: string | null;
  messages: Array<{ createdAt: string; fromStaff?: boolean }>;
}

/** "I did not run today" (./day-report) tells and asks nothing. */
export const asksForAnswer = (f: Pick<FeedbackLike, 'pain' | 'wantsFeedback' | 'comment' | 'activityId'>) =>
  f.pain === true || f.wantsFeedback === true || (!!f.comment?.trim() && !dayReportOf({ run: f.activityId, comment: f.comment }));

/** When a coach last answered it (a reply, a staff message, or "handled"), or null. */
export function answeredAt(f: FeedbackLike): string | null {
  const times = [f.coachReplyAt, ...f.messages.filter((m) => m.fromStaff).map((m) => m.createdAt)].filter(Boolean) as string[];
  return times.length ? times.sort().at(-1)! : null;
}

export function isWaiting(f: FeedbackLike): boolean {
  if (!asksForAnswer(f)) return false;
  const at = answeredAt(f);
  if (!at) return true;
  return f.messages.some((m) => !m.fromStaff && m.createdAt > at);
}

/**
 * Where a notification's `?feedback=<id>` opens. An alert about a new report opens "מחכים לך" while no coach
 * has answered it: "טופל" is on that tab. Everything else opens "הכל", the only tab with threads: a report
 * that was dealt with, one that is not in the list, and a runner's reply in a thread (it waits again, but
 * the coach has to read the reply).
 */
export function tabForFeedback(items: FeedbackLike[], id: string): 'waiting' | 'all' {
  const f = items.find((i) => i.id === id);
  return f && isWaiting(f) && !answeredAt(f) ? 'waiting' : 'all';
}

/** Pain that keeps coming back, by the body part a runner names. */
const BODY_PARTS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: 'shin', label: 'שין ספלינטס', re: /שין|shin/i },
  { key: 'knee', label: 'ברך', re: /ברך|ברכיים|knee/i },
  { key: 'ankle', label: 'קרסול', re: /קרסול|ankle/i },
  // Not `גב\b`: JS `\b` knows only ASCII word characters, so it never matched "כאב גב"
  // (a space or the end after a Hebrew letter is not a boundary to it). "Not followed by
  // another Hebrew letter" keeps גבוה / גבעה out and lets גב, בגב, גב תחתון in.
  { key: 'back', label: 'גב', re: /גב(?![\u05D0-\u05EA])|back/i },
  { key: 'achilles', label: 'אכילס', re: /אכילס|achill/i },
  { key: 'foot', label: 'כף רגל', re: /כף רגל|כפות|plantar|foot/i },
  { key: 'hip', label: 'ירך', re: /ירך|המסטרינג|hamstring|hip/i },
];

/** The message key (`feedbackInbox.part_<key>`) of a body part's name. */
export const bodyPartKey = (label: string) => BODY_PARTS.find((p) => p.label === label)?.key ?? null;

export function recurringPain(items: FeedbackLike[], now: Date = new Date()): { label: string; count: number } | null {
  const since = new Date(now.getTime() - 45 * 86_400_000).toISOString();
  let best: { label: string; count: number } | null = null;
  for (const part of BODY_PARTS) {
    const count = items.filter((f) => f.pain && f.createdAt >= since && part.re.test(f.painDetail || '')).length;
    if (count >= 2 && (!best || count > best.count)) best = { label: part.label, count };
  }
  return best;
}

export interface RunnerGroup<T extends FeedbackLike> {
  athleteId: string;
  /** Newest first. */
  items: T[];
  waiting: T[];
  pain: number;
  asks: number;
  /** The oldest waiting one: how long they have waited. */
  since: string | null;
  recurring: { label: string; count: number } | null;
  lastAnsweredAt: string | null;
}

/** One card per runner; who waits with pain first, then who has waited longest. */
export function groupByRunner<T extends FeedbackLike>(items: T[], now: Date = new Date()): RunnerGroup<T>[] {
  const by = new Map<string, T[]>();
  for (const f of items) by.set(f.athleteId, [...(by.get(f.athleteId) || []), f]);
  const groups = [...by.entries()].map(([athleteId, list]) => {
    const sorted = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const waiting = sorted.filter(isWaiting);
    const answers = sorted.map(answeredAt).filter(Boolean) as string[];
    return {
      athleteId,
      items: sorted,
      waiting,
      pain: waiting.filter((f) => f.pain).length,
      asks: waiting.filter((f) => f.wantsFeedback).length,
      since: waiting.length ? waiting[waiting.length - 1].createdAt : null,
      recurring: recurringPain(sorted, now),
      lastAnsweredAt: answers.length ? answers.sort().at(-1)! : null,
    };
  });
  return groups.sort((a, b) =>
    Number(b.pain > 0) - Number(a.pain > 0)
    || (a.since ?? '9').localeCompare(b.since ?? '9')
    || (b.lastAnsweredAt ?? '').localeCompare(a.lastAnsweredAt ?? ''));
}
