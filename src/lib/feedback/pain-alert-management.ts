import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows, readEnablementRows } from '@/lib/features/server';
import { isStaffRole } from '@/lib/constants';
import { isPushCategoryMuted } from '@/lib/notifications/prefs';

/**
 * S21: how the staff alert about a runner's answer (feedback-alerts.ts) reaches its people. While the switch is on:
 *   - the coach's alert about a pain is `management`, as Settings lists it, and `coach`, as it was: only muting both stops it;
 *   - about a pain it is held over the receiver's quiet hours and sent when they end, as Settings promises, not dropped;
 *   - who is on both lists (the staff list, the runner's own coaches) hears once.
 * It adds nobody. Off, or not read = sent as before.
 */
export const PAIN_ALERT_MANAGEMENT_FEATURE = 'pain_alert_management' as const;

type Db = SupabaseClient;

/** The club row only. */
export async function painAlertManagementOn(db: Db): Promise<boolean> {
  try {
    const rows = await enablementRows(PAIN_ALERT_MANAGEMENT_FEATURE, db as never);
    return !!rows && resolveClubScope(PAIN_ALERT_MANAGEMENT_FEATURE, rows);
  } catch {
    return false;
  }
}

/** The same, for a held push in the morning: null = not read, which is not "off". */
export async function painAlertManagementRead(db: Db): Promise<boolean | null> {
  const { rows, failed } = await readEnablementRows([PAIN_ALERT_MANAGEMENT_FEATURE], db as never);
  return failed ? null : !!rows && resolveClubScope(PAIN_ALERT_MANAGEMENT_FEATURE, rows);
}

/**
 * Of these people, on both lists: for whom the staff list's `management` push is enough. Not for who muted `management`
 * and not `coach`: only the coaches' push reaches them. Not read = nobody: they may hear twice, and never not at all.
 */
export async function staffPushIsEnough(db: Db, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  try {
    const { data, error } = await db.from('athletes').select('id, role, notification_prefs').in('id', ids);
    if (error) return new Set();
    const rows = (data || []) as Array<{ id: string; role?: string | null; notification_prefs?: Record<string, unknown> | null }>;
    const muted = (r: (typeof rows)[number], c: 'management' | 'coach') => isPushCategoryMuted(c, r.notification_prefs, isStaffRole(r.role), r.role);
    return new Set(rows.filter((r) => !muted(r, 'management') || muted(r, 'coach')).map((r) => r.id));
  } catch {
    return new Set();
  }
}
