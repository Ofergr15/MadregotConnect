import type { SupabaseClient } from '@supabase/supabase-js';
import { painAlertManagementRead } from '@/lib/feedback/pain-alert-management';
import { painRecipientIds, staffWhoMaySeePain } from '@/lib/feedback/pain-server';
import { feedbackRecipients } from '@/lib/notifications/feedback-recipients';
import { featureKnown, readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';
import { PeopleNotRead } from '@/lib/notifications/people-not-read';
import { HELD_KINDS, MORNING_KINDS, QUIET_DEFERRED_KIND, QUIET_HOLD_FEATURE } from '@/lib/notifications/quiet-hours';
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
/** S21: the pain in the answer about a run (lib/feedback/feedback-alerts.ts). Only a pain of it is ever held. */
const FEEDBACK_PAIN_KIND = 'feedback_alert';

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

/** How long after the quiet hours ended a held row is tried again, when who gets it could not be read. */
export const HELD_TRY_MS = 60 * 60_000;

/**
 * May the row be given back after PeopleNotRead? A held one, of any kind: for an hour from its own time, one try a minute at
 * most, and then it is let go (its inbox row was written at night), so a training reminder does not come after the training.
 * Every other row: as before.
 */
export function mayTryAgain(n: DeferredRow & { kind?: string | null; next_run_at?: string | null }, nowMs: number): boolean {
  if (n.kind !== QUIET_DEFERRED_KIND) return true;
  return nowMs < Date.parse(String(n.next_run_at)) + HELD_TRY_MS;
}

/** Throws PeopleNotRead for a pain alert when it could not be read whether they still get it: nothing was sent. */
export async function deferredStillEligible(db: Db, n: DeferredRow): Promise<{ ok: boolean; reason?: string; /** Dropped only for who muted this category too. */ orCategory?: NotificationCategory }> {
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
  // To whom it would still go now: the runner's coaches and managers, or staff who may see this runner's pain.
  if (kind === FEEDBACK_PAIN_KIND) {
    if (!n.actor_athlete_id || !n.audience_id) return { ok: false, reason: 'no_source_context' };
    let unread = false;
    try {
      const on = await painAlertManagementRead(db);
      if (on === false) return { ok: false, reason: 'feature_off' };
      if (on) {
        // The runner's own coaches first: theirs counts as `coach` too, as when it was held.
        const { ids, incomplete } = await feedbackRecipients(db, n.actor_athlete_id);
        if (ids.includes(n.audience_id)) return { ok: true, orCategory: 'coach' };
        if (incomplete) unread = true;
        const staff = await staffWhoMaySeePain(db, [n.audience_id], n.actor_athlete_id, () => { unread = true; });
        // The coaches not all read: this may be one of them, so theirs too.
        if (staff.includes(n.audience_id)) return incomplete ? { ok: true, orCategory: 'coach' } : { ok: true };
        if (!unread) return { ok: false, reason: 'not_a_recipient_now' };
      }
    } catch (err) {
      throw new PeopleNotRead('who may hear of it', err);
    }
    throw new PeopleNotRead('who may hear of it');
  }
  if (!kind || !PAIN_KINDS.has(kind)) return { ok: false, reason: 'no_source_context' };
  if (!n.actor_athlete_id || !n.audience_id) return { ok: false, reason: 'no_source_context' };
  let unread = false;
  let ids: string[];
  try {
    const on = await featureKnown('feedback_pain', n.actor_athlete_id, db);
    if (on === false) return { ok: false, reason: 'feature_off' };
    if (on === null) throw new Error('the switch was not read');
    ({ ids } = await painRecipientIds(db, n.actor_athlete_id, { onUnread: () => { unread = true; } }));
  } catch (err) {
    throw new PeopleNotRead('who may hear of it', err);
  }
  if (ids.includes(n.audience_id)) return { ok: true };
  // Missing from a list that was not all read is not "no longer theirs".
  if (unread) throw new PeopleNotRead('who may hear of it');
  return { ok: false, reason: 'not_a_recipient_now' };
}
