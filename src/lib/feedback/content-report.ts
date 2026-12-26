import { UUID_RE } from '@/lib/moderation/blocks';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

export interface FiledContentReport {
  targetType: string;
  targetId: string;
  authorId: string | null;
  reason: string | null;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A content report the app filed through POST /api/feedback (`feedbackFallback` in the app's Moderation.swift); null = ordinary feedback. */
export function contentReportOf(context: unknown): FiledContentReport | null {
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return null;
  const c = context as Record<string, unknown>;
  if (c.kind !== 'content_report') return null;
  return {
    targetType: text(c.targetType),
    targetId: text(c.targetId),
    authorId: UUID_RE.test(text(c.authorId)) ? text(c.authorId).toLowerCase() : null,
    reason: text(c.reason) || null,
  };
}

const ROW_AUTHOR: Record<string, { table: string; column: string } | undefined> = {
  feed_item: { table: 'feed_items', column: 'author_athlete_id' },
  comment: { table: 'feed_comments', column: 'athlete_id' },
};

/**
 * Who a content report is about. Our own row answers first; for everything else (chats, a shared run, a member's page)
 * it is the id the app sent. null = the request does not say, and then nobody can be left out.
 */
export async function reportedAthleteId(db: Db, r: FiledContentReport): Promise<string | null> {
  const src = Object.hasOwn(ROW_AUTHOR, r.targetType) ? ROW_AUTHOR[r.targetType] : undefined;
  if (src && UUID_RE.test(r.targetId)) {
    try {
      const { data, error } = await db.from(src.table).select(src.column).eq('id', r.targetId).maybeSingle();
      const found = (data as Record<string, string | null> | null)?.[src.column];
      if (!error && found) return found.toLowerCase();
    } catch { /* the id the app sent, below */ }
  }
  if (r.targetType === 'profile' && UUID_RE.test(r.targetId)) return r.targetId.toLowerCase();
  return r.authorId;
}

/** True only when the address is known to be that person's. */
export async function isAddressOf(db: Db, athleteId: string, address: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('athletes').select('email').eq('id', athleteId).maybeSingle();
    return !error && text((data as { email?: string | null } | null)?.email).toLowerCase() === address.trim().toLowerCase();
  } catch {
    return false;
  }
}
