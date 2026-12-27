import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { openToNewMessage } from './new-message';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

// ═════════════════════════════════════════════════════════════════════════════
// WHO RECEIVES EACH MANAGEMENT ALERT — as data, not as code.
//
// The club's staff alerts (a bug report, a pain flag, a store order, a stalled
// sync) used to have their recipient list compiled in: `staffRecipientIds()`.
// That list has now been narrowed twice in two days, each time by editing and
// deploying a function, and each time the club owner only found out it was wrong
// by counting pushes on his own phones. Two things were missing and neither is a
// code problem:
//
//   1. Nothing in the app said who an alert goes to. It was invisible.
//   2. Changing it needed a deploy, so "should the coach hear about pain?" was a
//      question nobody could answer by trying it.
//
// So the rule lives in `notification_routing` (migration 099): one row per
// (kind, role), edited from the Control Room → התראות screen. `recipientsForKind`
// is the single read, and every management sender goes through it.
//
// ── THREE PROPERTIES THAT ARE LOAD-BEARING ──────────────────────────────────
//
// • `null` and `[]` are different answers. `null` = "this kind has no routing
//   rows" (the migration isn't applied yet, or the table can't be read), and the
//   caller must fall back to its own hardcoded list — an unapplied migration must
//   never silence a bug report. `[]` = "configured, and configured to nobody",
//   which is a choice the screen let somebody make and must be honoured.
//
// • ROLES ONLY, and only staff-ish ones. A management alert names a person ("Dana
//   reported pain") and links into admin screens; routing one to `runner` would
//   fan a private report out to 23 people, which is one mis-tap away if the
//   screen offers the row at all. The screen doesn't offer it and this module
//   won't resolve it.
//
// • A recipient still has to WANT it. Routing decides who is on the list;
//   `notification_prefs` (the `management` category) still lets each of them turn
//   it off for themselves, exactly as before — filterByCategory on the send path
//   is unchanged. Routing is the club's decision, prefs are the person's.
// ═════════════════════════════════════════════════════════════════════════════

/** Postgres: relation does not exist — migration 099 not pasted in yet. */
const UNDEFINED_TABLE = '42P01';
/** Postgres: column does not exist — a partially applied 099. */
const UNDEFINED_COLUMN = '42703';

export const ROUTABLE_ROLES = ['admin', 'coach', 'academy_coach'] as const;
/** With `routed_alerts_all_roles` on. The manager is only ever an extra role (lib/auth/roles.ts), so `role` alone never finds one. */
export const ALL_ROUTABLE_ROLES = [...ROUTABLE_ROLES, 'academy_manager'] as const;
export type RoutableRole = (typeof ALL_ROUTABLE_ROLES)[number];

/**
 * F-13, OFF until the owner turns it on for the club: an alert finds people by every role they hold, "academy manager"
 * can be chosen, and an academy send that did not reach the watch raises `workout_delivery_failed` too. It brings
 * alerts to people who get none today, never to somebody under 21 or waiting for approval (./new-message). Unread = off,
 * and `onFailedRead` is told.
 */
export async function alertsByEveryRole(db?: Db, onFailedRead?: () => void): Promise<boolean> {
  try {
    const { rows, failed } = await readClubEnablementRows(['routed_alerts_all_roles'], (db ?? createServerClient()) as never);
    if (failed) onFailedRead?.();
    return resolveClubScope('routed_alerts_all_roles', rows ?? []);
  } catch {
    onFailedRead?.();
    return false;
  }
}

/** The roles the screen offers and a send looks at. */
export const rolesOffered = (everyRole: boolean): readonly RoutableRole[] => (everyRole ? ALL_ROUTABLE_ROLES : ROUTABLE_ROLES);

export interface RoutedKind {
  /** `scheduled_notifications.kind`, and the routing table's key. */
  kind: string;
  /** Hebrew label for the admin screen. */
  label: string;
  /** What actually triggers it — the screen shows this, because "sync_stalled" alone doesn't say when. */
  hint: string;
  /** Where it is sent from, so a reader can find the caller. */
  source: string;
}

/**
 * Every alert whose recipients are configurable, in the order the screen shows
 * them: the ones a human must act on first, the automatic health checks last.
 *
 * `program_week_missing` is the odd one out — it is not a
 * `scheduled_notifications.kind` (it's push-only, tagged `rollover:<week>`), so
 * here it is purely a routing key. It's on the list because it was the LAST
 * recipient rule still resolved by email address (`APPROVER_EMAILS`), which mails
 * every account a person holds rather than the one they run the club from.
 */
export const ROUTED_KINDS: RoutedKind[] = [
  {
    kind: 'problem_report',
    label: 'דיווח על באג',
    hint: 'אתלט שלח דיווח מתוך האפליקציה',
    source: 'api/feedback',
  },
  {
    kind: 'feedback_alert',
    label: 'דיווח על כאב',
    hint: 'אתלט סימן כאב או פציעה במשוב על אימון',
    source: 'api/workout-feedback',
  },
  {
    kind: 'pain_report',
    label: 'דיווח כאב (טופס חדש)',
    hint: 'רץ שלח דיווח כאב — רק המאמנים שלו (ובאקדמיה גם המנהלים). הניתוב יכול רק לצמצם',
    source: 'api/pain-reports',
  },
  {
    kind: 'availability_change',
    label: 'רץ סימן פציעה / הפסקה',
    hint: 'רץ סימן בעצמו שהוא פצוע או בהפסקה (או חזר)',
    source: 'api/athletes/[id]/availability',
  },
  {
    kind: 'account_delete_request',
    label: 'בקשה למחיקת חשבון',
    hint: 'רץ ביקש למחוק את החשבון — לטפל תוך 7 ימים (anonymise_athlete)',
    source: 'api/account/delete-request',
  },
  {
    kind: 'content_report',
    label: 'דיווח על תוכן',
    hint: 'דיווח של חבר מועדון על פוסט, תגובה, הודעה או תמונה — לטפל תוך 24 שעות (דרישת App Store)',
    source: 'api/moderation/report',
  },
  {
    kind: 'signup_request',
    label: 'בקשת הרשמה',
    hint: 'נרשם חדש ממתין לאישור. מגיע רק למי שיכולים לאשר (ואם אין ביניהם כזה, לכולם)',
    source: 'api/public/signup · lib/signup-queue',
  },
  {
    kind: 'group_change_request',
    label: 'בקשת מעבר דבוקה',
    hint: 'רץ ביקש לעבור דבוקה בהגדרה הראשונה של האפליקציה',
    source: 'api/onboarding/group-change',
  },
  {
    kind: 'ask_coach',
    label: 'שאלה למאמן (אקדמיה)',
    hint: 'מתאמן כתב בשיחה שלו עם המאמן — המאמנים שלו מקבלים תמיד; בלי ניתוב גם מנהלי האקדמיה',
    source: 'api/academy/threads/messages',
  },
  {
    kind: 'academy_applicant',
    label: 'מועמד חדש לאקדמיה',
    hint: 'מישהו מילא את טופס האקדמיה (מנהלי האקדמיה מקבלים תמיד)',
    source: 'api/academy/register',
  },
  {
    kind: 'store_order',
    label: 'הזמנה בחנות',
    hint: 'הזמנה חדשה בחנות המועדון',
    source: 'api/store/orders',
  },
  {
    kind: 'push_approval',
    label: 'אישור התראות לפני אימון',
    hint: 'יום לפני אימון איכות — התזכורות לרצים ממתינות לאישור',
    source: 'api/cron/tick',
  },
  {
    kind: 'workout_delivery_failed',
    label: 'אימון לא הגיע לשעון',
    hint: 'דחיפת אימון לגרמין נכשלה',
    source: 'api/garmin/push-workouts',
  },
  {
    kind: 'program_week_missing',
    label: 'תוכנית השבוע חסרה',
    hint: 'שבת 20:00 — אימונים או תזונה לשבוע הבא עוד לא הועלו',
    source: 'api/cron/tick',
  },
  {
    kind: 'plan_changed',
    label: 'התוכנית עודכנה אחרי פרסום',
    hint: 'מאמן שינה תוכנית שכבר פורסמה — עותק של הודעת השינוי',
    source: 'api/plan-builder/weeks/[week]/publish',
  },
  {
    kind: 'sync_stalled',
    label: 'הסנכרון נתקע',
    hint: 'פעם ביום ב-09:00 — אם לא נכנסה שום פעילות במשך 24 שעות',
    source: 'api/cron/tick',
  },
  {
    kind: 'race_official_result',
    label: 'תוצאה רשמית במרוץ',
    hint: 'ביום המרוץ, כשזמן השבב הרשמי של רץ מהמועדון מתפרסם — פעם אחת לכל רץ',
    source: 'api/cron/tick',
  },
  {
    kind: 'result_approval',
    label: 'תוצאה ממתינה לאישור',
    hint: 'כשתוצאה חדשה נכנסת לעשירייה הראשונה של המועדון. מגיעה למנהלים בלבד, גם אם סומנו תפקידים אחרים',
    source: 'lib/result-approval/notify',
  },
  {
    kind: 'session_folder_failed',
    label: 'תיקיית תמונות לא נוצרה',
    hint: 'Drive מסרב ליצור את תיקיית האימון האיכותי (3 ניסיונות ברצף) — פעם ביום',
    source: 'api/cron/tick',
  },
];

export const ROUTED_KIND_KEYS = new Set(ROUTED_KINDS.map((k) => k.kind));

export type RoutingMatrix = Record<string, Partial<Record<RoutableRole, boolean>>>;

/**
 * The whole table, as `matrix[kind][role] = enabled`. `null` when the table isn't
 * there — the admin screen renders "run the migration" rather than an empty grid
 * that looks like a club with no alerts configured.
 */
type Db = ReturnType<typeof createServerClient>;

export async function routingMatrix(db?: Db, onFailedRead?: () => void, everyRole = false): Promise<RoutingMatrix | null> {
  try {
    const supabase = db ?? createServerClient();
    const { data, error } = await supabase.from('notification_routing').select('kind, role, enabled');
    if (error) {
      if (error.code === UNDEFINED_TABLE || error.code === UNDEFINED_COLUMN) return null;
      throw error;
    }
    const matrix: RoutingMatrix = {};
    for (const row of (data || []) as Array<{ kind: string; role: string; enabled: boolean }>) {
      const role = rolesOffered(everyRole).find((r) => r === row.role);
      if (!role) continue; // a row somebody added by hand
      (matrix[row.kind] ||= {})[role] = !!row.enabled;
    }
    return matrix;
  } catch (err) {
    if (!isSchemaMissing(err)) onFailedRead?.();
    return null; // unreadable is "unconfigured", never a throw on a send path
  }
}

/**
 * The roles configured to receive `kind`, or `null` when the kind has no rows at
 * all. An empty array means "configured to nobody" — see the header.
 */
export async function rolesForKind(kind: string, db?: Db, onFailedRead?: () => void, known?: boolean): Promise<RoutableRole[] | null> {
  const everyRole = known ?? (await alertsByEveryRole(db));
  const matrix = await routingMatrix(db, onFailedRead, everyRole);
  const row = matrix?.[kind];
  if (!row || Object.keys(row).length === 0) return null;
  return rolesOffered(everyRole).filter((r) => row[r] === true);
}

/**
 * The athlete ids configured to receive `kind`, or `null` when it has no routing
 * rows and the caller should use its own fallback.
 *
 * No `status` filter, matching `staffRecipientIds()`: a suspended admin is a
 * situation nobody has, and inventing a rule here would make the routing screen's
 * recipient preview disagree with what actually gets sent — which is the exact
 * class of bug this module exists to end.
 *
 * `onFailedRead`: the answer stands on a read that failed, so somebody may be missing from it.
 */
export async function recipientsForKind(kind: string, db?: Db, onFailedRead?: () => void): Promise<string[] | null> {
  try {
    const everyRole = await alertsByEveryRole(db);
    const roles = await rolesForKind(kind, db, onFailedRead, everyRole);
    if (roles === null) return null;
    if (roles.length === 0) return [];
    const supabase = db ?? createServerClient();
    const { data, error } = await supabase.from('athletes').select('id').in('role', roles);
    if (error) {
      onFailedRead?.();
      return null; // couldn't resolve → let the caller's fallback answer
    }
    const ids = ((data || []) as Array<{ id: string }>).map((r) => r.id);
    if (everyRole) {
      // Failed (a database before migration 127): the main roles alone, as with the switch off.
      const { data: extra, error: extraError } = await supabase.from('athletes').select('id').overlaps('extra_roles', roles);
      if (extraError) {
        console.error('[routing] extra roles not read, only main roles are told:', kind, extraError.code ?? '');
        if (!isSchemaMissing(extraError)) onFailedRead?.();
      }
      const added = ((extra || []) as Array<{ id: string }>).map((r) => r.id).filter((id) => !ids.includes(id));
      ids.push(...await openToNewMessage(supabase as never, added));
    }
    // An admin alert reaches the owner's own account too (Ofer chose "both", 2026-10-20):
    // he runs with the club as role 'runner', so `role` alone never finds him. By his
    // address, not is_super_user — the operator account is a super user as well.
    if (roles.includes('admin')) {
      const { data: owner, error: ownerErr } = await supabase.from('athletes').select('id').eq('email', SUPER_USER_EMAIL);
      if (ownerErr) onFailedRead?.();
      for (const r of (owner || []) as Array<{ id: string }>) ids.push(r.id);
    }
    return [...new Set(ids)];
  } catch {
    onFailedRead?.();
    return null;
  }
}
