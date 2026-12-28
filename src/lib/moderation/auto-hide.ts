// Content-report auto-hide (task 223): once N DIFFERENT members have an open report on the same
// post or comment, the content is soft-hidden at once and staff are pushed, instead of it staying
// up until someone opens the queue. Staff still decide: the reports stay OPEN, and a staff
// "dismiss" puts the content back (lib/moderation/actions.ts + /api/moderation/reports).
//
// Club-wide switch, OFF unless set: app_settings key `moderation_auto_hide`
//   absent / 'off' / junk → off
//   'on'              → on, threshold DEFAULT_AUTO_HIDE_THRESHOLD (3)
//   '2' … '20'        → on, that threshold
// A read that fails is OFF — auto-hide removes a member's words, so it must never switch
// itself on.
//
// Only reversible targets are auto-hidden: feed posts and comments (deleted_at, which a dismiss
// clears). Chat / academy messages are Stream deletes that can't be undone, and Drive photos
// aren't ours — those still reach staff through the normal report push, never auto-hidden.
import type { SupabaseClient } from '@supabase/supabase-js';
import { getStreamServerClient } from '@/lib/stream/server';
import { auditModeration, hideTarget } from '@/lib/moderation/actions';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

export const AUTO_HIDE_SETTING_KEY = 'moderation_auto_hide';
export const DEFAULT_AUTO_HIDE_THRESHOLD = 3;
export const AUTO_HIDDEN_OUTCOME = 'auto_hidden';
export const RESTORED_OUTCOME = 'restored';

const TABLE: Record<string, string> = { feed_item: 'feed_items', comment: 'feed_comments' };
export const isAutoHideable = (targetType: string) => targetType in TABLE;

/** The threshold the setting turns on, or null for off. */
export function parseAutoHideSetting(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'on') return DEFAULT_AUTO_HIDE_THRESHOLD;
  if (!/^\d{1,2}$/.test(v)) return null;
  const n = Number(v);
  return n >= 2 && n <= 20 ? n : null;
}

export async function readAutoHideThreshold(db: SupabaseClient): Promise<number | null> {
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', AUTO_HIDE_SETTING_KEY).maybeSingle();
    if (error || !data) return null;
    return parseAutoHideSetting((data as { value?: unknown }).value);
  } catch {
    return null;
  }
}

/** Distinct members with an OPEN report on this target. A dismissed or actioned report doesn't count. */
export async function openReporterCount(db: SupabaseClient, targetType: string, targetId: string): Promise<number> {
  const { data, error } = await db.from('content_reports').select('reporter_athlete_id')
    .eq('target_type', targetType).eq('target_id', targetId).eq('status', 'open').limit(500);
  if (error) return 0;
  return new Set(((data || []) as Array<{ reporter_athlete_id: string | null }>).map((r) => r.reporter_athlete_id).filter(Boolean)).size;
}

export type AutoHideResult =
  | { hidden: false; reason: 'off' | 'not_hideable' | 'below_threshold' | 'already_hidden' | 'missing'; reporters?: number; threshold?: number }
  | { hidden: true; reporters: number; threshold: number };

/**
 * Called after a report is saved. Hides the target the first time the open-reporter count
 * reaches the threshold (an already-hidden target is left alone, so staff are pushed once),
 * and writes an audit row with no actor. Never throws: a failure here must not lose the report.
 */
export async function maybeAutoHide(
  db: SupabaseClient, input: { reportId: string; targetType: string; targetId: string }, now = new Date(),
): Promise<AutoHideResult> {
  try {
    const threshold = await readAutoHideThreshold(db);
    if (threshold == null) return { hidden: false, reason: 'off' };
    const table = TABLE[input.targetType];
    if (!table) return { hidden: false, reason: 'not_hideable' };
    const reporters = await openReporterCount(db, input.targetType, input.targetId);
    if (reporters < threshold) return { hidden: false, reason: 'below_threshold', reporters, threshold };

    const { data: row, error } = await db.from(table).select('id, deleted_at').eq('id', input.targetId).maybeSingle();
    if (error || !row) return { hidden: false, reason: 'missing', reporters, threshold };
    if ((row as { deleted_at: string | null }).deleted_at) return { hidden: false, reason: 'already_hidden', reporters, threshold };

    const outcome = await hideTarget(db, getStreamServerClient, input.targetType, input.targetId, now);
    if (outcome !== 'hidden') return { hidden: false, reason: 'missing', reporters, threshold };
    await auditModeration(db, {
      report_id: input.reportId, target_type: input.targetType, target_id: input.targetId,
      action: 'hide', outcome: AUTO_HIDDEN_OUTCOME, actor_athlete_id: null,
      note: `auto: ${reporters} members reported`, reports_closed: 0,
    }).catch((err) => console.error('auto-hide audit failed:', errorCode(err)));
    return { hidden: true, reporters, threshold };
  } catch (err) {
    console.error('moderation auto-hide failed:', errorCode(err));
    return { hidden: false, reason: 'off' };
  }
}

/**
 * Staff dismissed the reports on a target: if the LAST moderation decision on it was an
 * auto-hide (not a staff hide), put the content back. Returns true when it was restored.
 * Before migration 348 there is no audit trail to tell an auto-hide apart, so nothing is restored.
 */
export async function restoreIfAutoHidden(db: SupabaseClient, targetType: string, targetId: string): Promise<boolean> {
  const table = TABLE[targetType];
  if (!table) return false;
  const { data, error } = await db.from('moderation_actions').select('outcome, created_at')
    .eq('target_type', targetType).eq('target_id', targetId).in('action', ['hide', 'resolve']) // resolved while hidden = stays hidden
    .order('created_at', { ascending: false }).limit(1);
  if (error) {
    if (!isMissingTable(error)) console.error('auto-hide restore: audit read failed:', errorCode(error));
    return false;
  }
  const last = (data || [])[0] as { outcome: string } | undefined;
  if (!last || last.outcome !== AUTO_HIDDEN_OUTCOME) return false;
  const { data: restored, error: upErr } = await db.from(table).update({ deleted_at: null })
    .eq('id', targetId).not('deleted_at', 'is', null).select('id');
  if (upErr) throw new Error(upErr.message);
  return (restored?.length ?? 0) > 0;
}
