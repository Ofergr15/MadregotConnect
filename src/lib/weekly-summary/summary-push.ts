// ═════════════════════════════════════════════════════════════════════════════
// The weekly SUMMARY push (round 11, task 303): Sunday 19:00 Israel, the moment the
// weekly summary card opens (lib/week-story/summary.ts `summaryWindow`, served by
// GET /api/week-story?mode=summary). One push per member, about the activity week
// (Monday–Sunday) that closes tonight, with the same numbers the card shows.
//
// DRY RUN ONLY. Nothing in this file or in its server/route sends a push: the cron
// route answers with who WOULD get what. Turning it into a real send is a separate,
// reviewed change (docs/night-questions/r11-303.md).
//
// Everything here is pure: time / prefs / summary in, decisions and copy out.
// ═════════════════════════════════════════════════════════════════════════════

import { israelNow, israelToday } from '@/lib/utils';
import { summaryWindow, type SummaryWindow, type WeekSummary } from '@/lib/week-story/summary';
import { isKindMuted, isClubAccount, type SavedPrefs } from '@/lib/notifications/prefs';
import { quietDecision, readQuietHours } from '@/lib/notifications/quiet-hours';
import { localeFromPrefs, type NotificationLocale } from '@/lib/notifications/locale';

/** scheduled_notifications kind / KIND_CATEGORY key (the `week_summary` switch, like the weekly recap). */
export const WEEK_SUMMARY_PUSH_KIND = 'week_summary';
/** The feature flag (default off) that opens the push to a member. */
export const WEEK_SUMMARY_PUSH_FLAG = 'week_summary_push' as const;
/** The web feed carries the weekly summary card (WeekSummaryCard); the native app opens its week tab. */
export const WEEK_SUMMARY_PUSH_URL = '/feed';
/** The Israel hour the push belongs to — the hour the card opens. */
export const WEEK_SUMMARY_PUSH_HOUR = 19;

/**
 * Is `now` the Sunday 19:00–19:59 Israel hour? DST-safe: the weekday and hour are read
 * in Asia/Jerusalem through Intl, so 19:00 is 16:00 UTC in summer (IDT, +3) and 17:00
 * UTC in winter (IST, +2), and the route can be pinged every hour all year.
 * Returns the activity week the push is about, or null outside that hour.
 */
export function summaryPushWindow(now: Date): SummaryWindow | null {
  const { weekday, hour } = israelNow(now);
  if (weekday !== 0 || hour !== WEEK_SUMMARY_PUSH_HOUR) return null;
  return summaryWindow(israelToday(now), hour);
}

export interface RecipientFacts {
  athleteId: string;
  role?: string | null;
  isStaff?: boolean;
  status?: string | null;
  prefs?: (SavedPrefs & Record<string, unknown>) | null;
  /** The week_summary_push flag, resolved for this member. */
  flagOn: boolean;
}

export type SkipReason = 'not_active' | 'flag_off' | 'club_account' | 'muted' | 'quiet_hours' | 'no_runs';

export type RecipientDecision = { send: true; locale: NotificationLocale } | { send: false; reason: SkipReason };

/**
 * Who may get it, before the week is read: active members with the flag on, who did
 * not mute the week summary (or achievements, while they set no choice of its own) and are not inside their
 * own quiet hours at `nowMs`. The club account never does (it is not a runner).
 */
export function decideRecipient(f: RecipientFacts, nowMs: number): RecipientDecision {
  if (f.status && f.status !== 'active') return { send: false, reason: 'not_active' };
  if (isClubAccount(f.role)) return { send: false, reason: 'club_account' };
  if (!f.flagOn) return { send: false, reason: 'flag_off' };
  if (isKindMuted(WEEK_SUMMARY_PUSH_KIND, f.prefs ?? null, f.isStaff, f.role)) return { send: false, reason: 'muted' };
  if (quietDecision(WEEK_SUMMARY_PUSH_KIND, readQuietHours(f.prefs), nowMs) !== 'send') return { send: false, reason: 'quiet_hours' };
  return { send: true, locale: localeFromPrefs(f.prefs ?? null) };
}

const fmtKm = (km: number) => (Math.round(km * 10) / 10).toLocaleString('en-US');
const fmtPace = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;

/** The push text, from the same WeekSummary the card renders (so the two cannot disagree). */
export function summaryPushCopy(locale: NotificationLocale, s: WeekSummary): { title: string; body: string } {
  const n = s.numbers;
  if (locale === 'he') {
    const parts = [`${fmtKm(n.km)} ק״מ`, n.runs === 1 ? 'ריצה אחת' : `${n.runs} ריצות`];
    if (s.paceSeconds) parts.push(`קצב ${fmtPace(s.paceSeconds)}`);
    if (n.planShare != null) parts.push(`${Math.round(n.planShare * 100)}% מהתוכנית`);
    return { title: 'הסיכום השבועי שלך 📊', body: `${parts.join(' · ')} — ${s.highlight.text}` };
  }
  const parts = [`${fmtKm(n.km)} km`, n.runs === 1 ? '1 run' : `${n.runs} runs`];
  if (s.paceSeconds) parts.push(`${fmtPace(s.paceSeconds)}/km`);
  if (n.planShare != null) parts.push(`${Math.round(n.planShare * 100)}% of plan`);
  return { title: 'Your weekly summary 📊', body: `${parts.join(' · ')} (Mon–Sun).` };
}
