// Content-report moderation (task 185): what staff can do with a report, and the audit trail.
//
// Reports (migration 203) are per reporter; the content is per target. So every decision is taken
// on the TARGET: dismissing, resolving or hiding closes every open report on that target at once,
// and one row in moderation_actions (migration 348) says who decided what, when, and how many
// reports it closed. Nothing here notifies anybody — not the reporters, not the author.
//
// "Hide" uses each target's own soft delete, so every existing reader already respects it:
//   feed_item / comment         → deleted_at = now() (the feed and the comment counters skip it)
//   *_chat_message / academy    → Stream soft delete (the bubble reads "deleted" for everyone)
//   meetup_message, workout_share, member_message → the words are replaced for good (these rows have no soft delete)
//   photo                       → not hideable here (Drive photos aren't ours to delete) → 422
import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { ERASED_MESSAGE } from '@/lib/chat/erased';
import { packChannelId } from '@/lib/packs/server';
import { CHANNEL_TYPE } from '@/lib/stream/constants';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

export const MODERATION_ACTIONS = ['dismiss', 'resolve', 'hide'] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** The content_reports status each action leaves the target's open reports in. */
export const STATUS_AFTER: Record<ModerationAction, 'dismissed' | 'actioned'> = {
  dismiss: 'dismissed', resolve: 'actioned', hide: 'actioned',
};

export const NOTE_MAX = 500;
export const LIST_PAGE_DEFAULT = 50;
export const LIST_PAGE_MAX = 100;

const SOFT_DELETE_TABLE: Record<string, string> = { feed_item: 'feed_items', comment: 'feed_comments' };
const STREAM_TARGETS = new Set(['run_chat_message', 'academy_message', 'group_chat_message']);

/** Rows with no deleted_at: the text column is what goes. Not reversible, so never automatic (lib/moderation/auto-hide). */
const REPLACED: Record<string, { table: string; column: string } | undefined> = {
  meetup_message: { table: 'run_meetup_messages', column: 'body' },
  workout_share: { table: 'workout_shares', column: 'message' },
  member_message: { table: 'member_messages', column: 'body' },
};

export const isHideable = (targetType: string) =>
  targetType in SOFT_DELETE_TABLE || targetType in REPLACED || STREAM_TARGETS.has(targetType);

export function parseAction(body: unknown):
  { ok: true; value: { reportId: string; action: ModerationAction; note: string | null } } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const reportId = typeof b.reportId === 'string' ? b.reportId.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reportId)) return { ok: false, error: 'invalid reportId' };
  if (!MODERATION_ACTIONS.includes(b.action as ModerationAction)) return { ok: false, error: 'action must be dismiss, resolve or hide' };
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim() : null;
  if (note && note.length > NOTE_MAX) return { ok: false, error: 'note too long' };
  return { ok: true, value: { reportId, action: b.action as ModerationAction, note } };
}

/** Keyset cursor over (created_at DESC, id DESC): `<iso>|<uuid>`. Null for junk. */
export function parseCursor(raw: string | null): { at: string; id: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2}))\|([0-9a-f-]{36})$/i.exec(raw || '');
  return m && Number.isFinite(Date.parse(m[1])) ? { at: m[1], id: m[2] } : null;
}
export const cursorOf = (r: { created_at: string; id: string }) => `${r.created_at}|${r.id}`;

/**
 * Is this a message of a pack chat, which only an admin hides? By the message's own room and not by the report's word:
 * a report says what the reporter's phone sent, and a pack message reported as a run chat one is still a pack message.
 * Throws when Stream could not say.
 */
export async function isPackChatTarget(stream: () => StreamChat, targetType: string, targetId: string): Promise<boolean> {
  if (targetType === 'group_chat_message') return true;
  if (!STREAM_TARGETS.has(targetType)) return false;
  try {
    const { message } = await stream().getMessage(targetId);
    return !!message?.cid?.startsWith(`${CHANNEL_TYPE}:${packChannelId('')}`);
  } catch (err) {
    if (/not found|does not exist/i.test(String(err))) return false;
    throw err;
  }
}

/**
 * Hide one target. Idempotent: an already-hidden feed row is left with its first deleted_at, and
 * Stream's "already deleted" counts as done. Returns 'hidden', 'missing' (no such content — the
 * reports can still be closed) or 'unsupported'.
 */
export async function hideTarget(
  db: SupabaseClient, stream: () => StreamChat, targetType: string, targetId: string, now = new Date(),
): Promise<'hidden' | 'missing' | 'unsupported'> {
  const table = SOFT_DELETE_TABLE[targetType];
  if (table) {
    const { data, error } = await db.from(table).update({ deleted_at: now.toISOString() })
      .eq('id', targetId).is('deleted_at', null).select('id');
    if (error) throw new Error(error.message);
    if (data?.length) return 'hidden';
    const { data: row } = await db.from(table).select('id').eq('id', targetId).maybeSingle();
    return row ? 'hidden' : 'missing';
  }
  const text = REPLACED[targetType];
  if (text) {
    const { data: row, error } = await db.from(text.table).select(`id, ${text.column}`).eq('id', targetId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return 'missing';
    const words = (row as unknown as Record<string, string | null>)[text.column];
    if (!words || words === ERASED_MESSAGE) return 'hidden';
    const { error: writeError } = await db.from(text.table).update({ [text.column]: ERASED_MESSAGE }).eq('id', targetId);
    if (writeError) throw new Error(writeError.message);
    return 'hidden';
  }
  if (STREAM_TARGETS.has(targetType)) {
    try {
      await stream().deleteMessage(targetId);
      return 'hidden';
    } catch (err) {
      const msg = String(err);
      if (/already deleted/i.test(msg)) return 'hidden';
      if (/not found|does not exist/i.test(msg)) return 'missing';
      throw err;
    }
  }
  return 'unsupported';
}

export interface ModerationAuditRow {
  report_id: string;
  target_type: string;
  target_id: string;
  action: ModerationAction;
  outcome: string;
  actor_athlete_id: string | null;
  note: string | null;
  reports_closed: number;
  created_at?: string;
}

/** Writes the audit row. Before migration 348 the table is missing: the decision stands, logged. */
export async function auditModeration(db: SupabaseClient, row: ModerationAuditRow): Promise<'ok' | 'unmigrated'> {
  const { error } = await db.from('moderation_actions').insert(row);
  if (!error) return 'ok';
  if (isMissingTable(error)) {
    console.warn('moderation audit: migration 348 not applied — action not audited', row.action, row.target_type);
    return 'unmigrated';
  }
  throw new Error(error.message);
}

/**
 * A closed report is opened again in its own row, which then forgets who closed it. That stays here, dated when it was closed, unless the
 * decision wrote its own row at the time. Never throws: the new report is saved by now.
 */
export async function keepWhoClosed(
  db: SupabaseClient, r: { id: string; status: string; target_type: string; target_id: string; handled_at: string | null; handled_by: string | null },
): Promise<void> {
  if (!r.handled_at) return;
  try {
    let written = db.from('moderation_actions').select('id').eq('target_type', r.target_type).eq('target_id', r.target_id)
      .gte('created_at', new Date(Date.parse(r.handled_at) - 1000).toISOString()).lte('created_at', new Date(Date.parse(r.handled_at) + 60_000).toISOString());
    written = r.handled_by ? written.eq('actor_athlete_id', r.handled_by) : written.is('actor_athlete_id', null);
    const { data, error } = await written.limit(1);
    if (error && isMissingTable(error)) return;
    if (error) throw error;
    if (data?.length) return;
    await auditModeration(db, {
      report_id: r.id, target_type: r.target_type, target_id: r.target_id, action: r.status === 'dismissed' ? 'dismiss' : 'resolve', outcome: r.status,
      actor_athlete_id: r.handled_by, note: null, reports_closed: 1, created_at: r.handled_at,
    });
  } catch (err) { console.error('moderation audit: who closed the report before was not kept:', errorCode(err)); }
}
