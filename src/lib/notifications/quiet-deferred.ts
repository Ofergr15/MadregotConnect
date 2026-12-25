import type { SupabaseClient } from '@supabase/supabase-js';
import { isFeatureEnabled } from '@/lib/features/server';
import { painRecipientIds } from '@/lib/feedback/pain-server';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';
import { HELD_KINDS, MORNING_KINDS, QUIET_HOLD_FEATURE } from '@/lib/notifications/quiet-hours';
import type { NotificationCategory } from '@/lib/push';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

/**
 * A pain alert held over a staff member's quiet hours (lib/push.ts → `quiet_deferred` row) is
 * re-sent hours later by cron/notifications. By then the feature may be off for that runner,
 * or the recipient may no longer be one of the runner's coaches. So delivery re-checks
 * (2026-11-22) instead of sending a stale copy:
 *   - the source kind (kept in `created_by` as `quiet:<kind>` — no migration) is a pain kind;
 *   - the runner (`actor_athlete_id`) still has feedback_pain;
 *   - the recipient (`audience_id`) is still among painRecipientIds(runner).
 * A row without that context (written before this change) cannot be checked and is not sent.
 */
export const DEFERRED_SOURCE_PREFIX = 'quiet:';
const PAIN_KINDS = new Set(['pain_report', 'pain_no_checkin']);

/** SC-2: is the club holding plan_ready / training_before over quiet hours? Club scope; a failed read is OFF. */
export async function quietHoldOn(db?: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([QUIET_HOLD_FEATURE], db as never);
    if (failed) return false;
    return resolveClubScope(QUIET_HOLD_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

function sourceKind(n: DeferredRow): string | null {
  return typeof n.created_by === 'string' && n.created_by.startsWith(DEFERRED_SOURCE_PREFIX)
    ? n.created_by.slice(DEFERRED_SOURCE_PREFIX.length) : null;
}

/**
 * The category a held row is re-sent under: a member's own plan / training reminder keeps its own (plan_ready /
 * workouts), so their switch still governs it at delivery; a pain alert stays `management`, as it always was.
 */
export function deferredCategory(n: DeferredRow): NotificationCategory {
  const kind = sourceKind(n);
  if (kind && (HELD_KINDS.includes(kind) || MORNING_KINDS.includes(kind))) return (KIND_CATEGORY[kind] as NotificationCategory | undefined) ?? 'management';
  return 'management';
}

export interface DeferredRow { created_by?: string | null; actor_athlete_id?: string | null; audience_id?: string | null }

export async function deferredStillEligible(db: Db, n: DeferredRow): Promise<{ ok: boolean; reason?: string }> {
  const kind = sourceKind(n);
  // SC-2: a member's own held reminder — to that member, while the hold is still on.
  if (kind && HELD_KINDS.includes(kind)) {
    if (!n.audience_id) return { ok: false, reason: 'no_source_context' };
    return (await quietHoldOn(db)) ? { ok: true } : { ok: false, reason: 'feature_off' };
  }
  // A pack leader's welcome: while they are still in that pack (lib/packs/welcome-server.ts).
  if (kind && MORNING_KINDS.includes(kind)) {
    if (!n.actor_athlete_id || !n.audience_id) return { ok: false, reason: 'no_source_context' };
    try {
      const { welcomeStillRight } = await import('@/lib/packs/welcome-server');
      return (await welcomeStillRight(db as never, n.actor_athlete_id, n.audience_id)) ? { ok: true } : { ok: false, reason: 'not_a_recipient_now' };
    } catch {
      return { ok: false, reason: 'check_failed' };
    }
  }
  if (!kind || !PAIN_KINDS.has(kind)) return { ok: false, reason: 'no_source_context' };
  if (!n.actor_athlete_id || !n.audience_id) return { ok: false, reason: 'no_source_context' };
  try {
    if (!(await isFeatureEnabled('feedback_pain', n.actor_athlete_id, db))) return { ok: false, reason: 'feature_off' };
    const { ids } = await painRecipientIds(db, n.actor_athlete_id);
    if (!ids.includes(n.audience_id)) return { ok: false, reason: 'not_a_recipient_now' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'check_failed' };
  }
}
