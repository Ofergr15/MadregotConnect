import { NextResponse } from 'next/server';

/**
 * Moderation (migration 203): content reports and member blocks.
 *
 * Blocks are one-way and private: the blocker stops seeing the blocked member's
 * feed items and comments; the blocked member is never told and sees nothing change.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Accepted by the table since 203. */
const TYPES_203 = ['feed_item', 'comment', 'run_chat_message', 'academy_message', 'photo'] as const;
/** The pack chat, a run-together chat message, the message on a shared workout: the table takes them from
 *  migration 462, and the route only while `chat_reports_in_list` is on. */
export const TYPES_462 = ['group_chat_message', 'meetup_message', 'workout_share'] as const;
/** 462's, and a message of a private conversation (migration 471): the same switch, the same rules. */
export const CHAT_TYPES = [...TYPES_462, 'member_message'] as const;
export const TARGET_TYPES = [...TYPES_203, ...CHAT_TYPES] as const;
export const REASONS = ['offensive', 'harassment', 'spam', 'privacy', 'other'] as const;
export const NOTE_MAX = 500;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when the error means "migration 203 is not applied" (missing table). */
export function moderationUnmigrated(e: { code?: string; message?: string } | null | undefined): boolean {
  if (!e) return false;
  return e.code === '42P01' || e.code === 'PGRST205' || /content_reports|athlete_blocks/.test(e.message || '');
}

/** The 503 the native client reads as "fall back to /api/feedback". */
export const unmigratedResponse = () =>
  NextResponse.json({ error: 'moderation not migrated yet (203)', migrated: false }, { status: 503 });

/** The table refused a 462 type: its CHECK (23514) is still 203's (or 462's). Same 503 as an unmigrated table, so the app falls back. */
export const typeUnmigrated = (targetType: string, e: { code?: string } | null | undefined): boolean =>
  e?.code === '23514' && (CHAT_TYPES as readonly string[]).includes(targetType);
export const typeUnmigratedResponse = () =>
  NextResponse.json({ error: 'this report type is not migrated yet (462, 471)', migrated: false }, { status: 503 });

/**
 * Everyone `viewerId` has blocked. Fails OPEN: no viewer, a missing table or a
 * failed read is an empty set, so an unapplied migration never blanks the feed.
 */
export async function blockedAuthorIds(db: Db, viewerId: string | null | undefined): Promise<Set<string>> {
  if (!viewerId) return new Set();
  try {
    const { data, error } = await db.from('athlete_blocks').select('blocked_athlete_id').eq('blocker_athlete_id', viewerId);
    if (error) return new Set();
    return new Set((data || []).map((r: { blocked_athlete_id: string }) => r.blocked_athlete_id));
  } catch {
    return new Set();
  }
}

export interface ReportInput {
  targetType: (typeof TARGET_TYPES)[number];
  targetId: string;
  authorId: string | null;
  reason: (typeof REASONS)[number];
  note: string | null;
}

/** Does the body ask for one of the 462 types? Only then is the switch read. */
export const asksChatType = (body: unknown): boolean =>
  (CHAT_TYPES as readonly unknown[]).includes((body as { targetType?: unknown } | null)?.targetType);

/** `chats`: the 462 types are taken too. Without it they are refused like every unknown type, and the app sends the report to /api/feedback. */
export function validateReport(body: unknown, chats = false): { ok: true; value: ReportInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!(chats ? TARGET_TYPES : TYPES_203).includes(b.targetType as never)) return { ok: false, error: 'invalid targetType' };
  const targetId = typeof b.targetId === 'string' ? b.targetId.trim() : '';
  if (!targetId || targetId.length > 200) return { ok: false, error: 'invalid targetId' };
  if (!REASONS.includes(b.reason as never)) return { ok: false, error: 'invalid reason' };
  let authorId: string | null = null;
  if (b.authorId != null && b.authorId !== '') {
    if (typeof b.authorId !== 'string' || !UUID_RE.test(b.authorId)) return { ok: false, error: 'invalid authorId' };
    authorId = b.authorId;
  }
  let note: string | null = null;
  if (b.note != null) {
    if (typeof b.note !== 'string') return { ok: false, error: 'invalid note' };
    if (b.note.length > NOTE_MAX) return { ok: false, error: `note exceeds ${NOTE_MAX} characters` };
    note = b.note.trim() || null;
  }
  return {
    ok: true,
    value: { targetType: b.targetType as ReportInput['targetType'], targetId, authorId, reason: b.reason as ReportInput['reason'], note },
  };
}

/**
 * Of `recipientIds`, the ones who blocked `actorId` — a member who blocked someone is
 * never pushed "X tagged you" by them. Fails OPEN (empty set) like blockedAuthorIds:
 * a missing table or failed read suppresses nobody.
 */
export async function recipientsWhoBlocked(db: Db, actorId: string | null | undefined, recipientIds: readonly string[]): Promise<Set<string>> {
  if (!actorId || recipientIds.length === 0) return new Set();
  try {
    const { data, error } = await db
      .from('athlete_blocks')
      .select('blocker_athlete_id')
      .eq('blocked_athlete_id', actorId)
      .in('blocker_athlete_id', [...recipientIds]);
    if (error) return new Set();
    return new Set((data || []).map((r: { blocker_athlete_id: string }) => r.blocker_athlete_id));
  } catch {
    return new Set();
  }
}
