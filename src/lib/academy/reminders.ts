/**
 * The manager's "תזכורת" on broken service promises (design/academy-wire/server-routes.md B4, Q-167).
 * Pure: who gets a reminder of which kind, and what it says. The route (app/api/academy/reminders)
 * reads the hub rows and sends; the promise rules themselves stay in service-promises.ts, so the
 * reminder, the coach's flag count and the manager's "פספוסי שירות" can never disagree.
 */
import type { TraineePromises } from './service-promises';
import type { NotificationLocale } from '@/lib/notifications/locale';

export const REMINDER_KINDS = ['plan', 'reply', 'contact'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

/** The notification kind (prefs.ts KIND_CATEGORY → 'management'). */
export const REMINDER_NOTIFICATION_KIND = 'academy_service_reminder';

/** One reminder per (kind, coach, plan week): the dedup window covers the whole week. */
export const REMINDER_DEDUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Most coach ids one request may name (the academy has a handful; this only bounds a bad body). */
export const MAX_REMINDER_COACHES = 200;

export function isReminderKind(v: unknown): v is ReminderKind {
  return typeof v === 'string' && (REMINDER_KINDS as readonly string[]).includes(v);
}

/** Is this trainee's promise of `kind` broken? Same rules countPromises() counts. */
export function promiseBroken(t: TraineePromises, kind: ReminderKind): boolean {
  if (kind === 'plan') return t.plan !== 'ready';
  if (kind === 'reply') return t.replyLate;
  return t.contactLate;
}

/**
 * Per coach id → how many of their trainees have a broken promise of `kind` (a shared trainee counts
 * for each coach). `only` narrows to the coaches the manager picked; a picked coach with nothing
 * broken is left out, so a reminder never reaches a coach who owes nothing.
 */
export function coachesToRemind(
  rows: ReadonlyArray<TraineePromises & { coachIds: string[] }>,
  kind: ReminderKind,
  only?: ReadonlySet<string> | null,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!promiseBroken(r, kind)) continue;
    for (const c of r.coachIds) {
      if (only && !only.has(c)) continue;
      out.set(c, (out.get(c) || 0) + 1);
    }
  }
  return out;
}

/** `${kind}:${planWeekStart}` — with the recipient, dedup.ts makes it one per (kind, coach, week). */
export function reminderObjectId(kind: ReminderKind, planWeekStart: string): string {
  return `${kind}:${planWeekStart}`;
}

/** The push copy. Hebrew is gender-neutral (plural / infinitive phrasing); he and en say the same. */
export function reminderCopy(kind: ReminderKind, n: number, locale: NotificationLocale): { title: string; body: string } {
  if (locale === 'en') {
    const title = 'Academy reminder';
    if (kind === 'plan') return { title, body: `Next week's plan is still missing for ${n} of your trainees.` };
    if (kind === 'reply') return { title, body: `Feedback has waited over 24 hours for a reply from ${n} of your trainees.` };
    return { title, body: `No contact for over 7 days with ${n} of your trainees.` };
  }
  const title = 'תזכורת מהאקדמיה';
  if (kind === 'plan') return { title, body: `תוכנית לשבוע הבא עדיין חסרה ל־${n} מהמתאמנים שלך.` };
  if (kind === 'reply') return { title, body: `משוב מחכה לתשובה יותר מ־24 שעות אצל ${n} מהמתאמנים שלך.` };
  return { title, body: `אין קשר יותר מ־7 ימים עם ${n} מהמתאמנים שלך.` };
}
