import type { FeatureKey } from '@/lib/features/flags';

/**
 * The admin's ניהול rows that each hold several places (2026-10-20): one row on the
 * Management page, one short list behind it (/dashboard/manage/[group]) — two levels
 * at most. Every href is an existing screen; nothing here is a copy of one.
 */
export interface ManageItem {
  label: string; sub?: string; href: string; also?: string;
  /** Shown only while this switch is on for the reader, and then marked "new". */
  feature?: FeatureKey;
  /** For a club coach or an admin only (mayWriteClubPlan), as its API. */
  clubStaff?: true;
}
export interface ManageGroup { key: 'staff' | 'club' | 'notify' | 'access'; title: string; items: ManageItem[] }

export const MANAGE_GROUPS: ManageGroup[] = [
  // כלי צוות (round 9, tasks 250–255): the coaching screens under /dashboard/staff/*, one
  // row each. First, because it is the daily work; every screen's API still gates itself.
  {
    key: 'staff', title: 'כלי צוות',
    items: [
      { label: 'מחכה לך', sub: 'הצטרפות, כאב ותשלומים — עם הפעולה', href: '/dashboard/staff/waiting', also: 'ממתינים בקשות כאב תשלום' },
      { label: 'סיכום יומי', sub: 'כמה רצו, מאמץ ותוכנית מול ביצוע, לפי דבוקה', href: '/dashboard/staff/daily-summary', also: 'סיכום אימון חשוב מאמץ כאב איכות', feature: 'quality_summary_page', clubStaff: true },
      { label: 'מי עוד לא רץ', sub: 'השבוע, לפי דבוקה, עם הודעה לכולם', href: '/dashboard/staff/not-run', also: 'לא רצו השבוע הודעה תזכורת' },
      { label: 'העברת רץ לדבוקה', sub: 'מה ישתנה בשעון — לפני שמאשרים', href: '/dashboard/staff/pack-move', also: 'העברה דבוקה קבוצה שעון' },
      { label: 'הודעות מתוזמנות', sub: 'הודעות וסקרים לפי שעה וימים', href: '/dashboard/staff/scheduled', also: 'תזמון הודעה סקר שעה חוזר' },
      { label: 'נוכחות לפי יום', sub: 'מי עשה צ׳ק־אין, ואישור בלחיצה', href: '/dashboard/staff/attendance-day', also: 'נוכחות צק אין הגיע אימון' },
    ],
  },
  {
    key: 'club', title: 'המועדון',
    items: [
      { label: 'תגים', sub: 'מה פותח כל תג', href: '/dashboard/settings?tab=badges' },
      { label: 'אתגרים', sub: 'האתגר החודשי', href: '/dashboard/settings?tab=challenges' },
      { label: 'חנות', sub: 'מוצרים, מידות ומלאי', href: '/dashboard/settings?tab=store' },
      { label: 'הטבות', sub: 'השותפים והקודים', href: '/dashboard/settings?tab=perks' },
    ],
  },
  {
    key: 'notify', title: 'התראות ותזכורות',
    items: [
      { label: 'בריאות ההתראות', sub: 'מה באמת הוצג בטלפונים', href: '/dashboard/push-health', also: 'התראות הגיעו הוצגו' },
      { label: 'התראות', sub: 'מה נשלח לחברים', href: '/dashboard/settings?tab=notifications' },
      { label: 'תזכורות', sub: 'לפני אימון ובערב', href: '/dashboard/settings?tab=reminders' },
    ],
  },
  {
    key: 'access', title: 'הרשאות ותחזוקה',
    items: [
      { label: 'הרשאות', sub: 'מי רואה ומפרסם מה, עמודים והתראות ניהול', href: '/dashboard/access', also: 'הרשאות תוכן מפרסם עמודים טאבים התראות ניהול ניתוב' },
      { label: 'תפקידים', sub: 'מאמנים, מנהלים, גרעין', href: '/dashboard/roles' },
      { label: 'שגיאות השרת', sub: 'מה נשבר השבוע ובאיזו תדירות', href: '/dashboard/errors', also: 'שגיאות לוג באגים' },
      { label: 'מצב תחזוקה', sub: 'מי נכנס בזמן תחזוקה', href: '/dashboard/athletes', also: 'תחזוקה' },
      { label: 'כל ההגדרות', sub: 'כל השאר', href: '/dashboard/settings' },
    ],
  },
];

/** The items this reader sees: one behind a switch only while it is on for them (not read = off). */
export function shownItems(g: ManageGroup, features: Record<string, boolean>, clubStaff = true): ManageItem[] {
  return g.items.filter((i) => (!i.feature || features[i.feature] === true) && (!i.clubStaff || clubStaff));
}
