import { contentReportOf } from '@/lib/feedback/content-report';
import { UUID_RE } from '@/lib/moderation/blocks';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;
interface Target { type: string; id: string; author: string | null }

/** The app's own fields of a content report: all that is left of `context` in a row without its reporter. */
const REPORT_FIELDS = ['kind', 'page', 'targetType', 'targetId', 'authorId', 'reason'];
const AUTHOR_OF: Record<string, { table: string; column: string } | undefined> = {
  feed_item: { table: 'feed_items', column: 'author_athlete_id' },
  comment: { table: 'feed_comments', column: 'athlete_id' },
};
const low = (v: unknown) => (typeof v === 'string' && v ? v.toLowerCase() : null);

/** Which of these reports are about the caller. One whose author could not be read counts as one. */
async function aboutCaller(db: Db, caller: VerifiedCaller, targets: Target[]): Promise<boolean[]> {
  const me = new Set([low(caller.athleteId), low(caller.viewingAsById)].filter((x): x is string => !!x));
  if (!me.size || !targets.length) return targets.map(() => false);
  const authors = new Map<string, string | null>();
  const unread = new Set<string>();
  await Promise.all(Object.entries(AUTHOR_OF).map(async ([type, src]) => {
    const ids = [...new Set(targets.filter((t) => t.type === type && UUID_RE.test(t.id)).map((t) => t.id.toLowerCase()))];
    if (!src || !ids.length) return;
    try {
      const { data, error } = await db.from(src.table).select(`id, ${src.column}`).in('id', ids);
      if (error) throw error;
      for (const r of (data ?? []) as unknown as Row[]) authors.set(`${type}:${low(r.id)}`, low(r[src.column]));
    } catch (err) {
      console.error(`reports: the authors in ${src.table} were not read:`, err);
      unread.add(type);
    }
  }));
  return targets.map((t) => {
    if (unread.has(t.type)) return true;
    const who = authors.get(`${t.type}:${t.id.toLowerCase()}`) ?? (t.type === 'profile' ? low(t.id) : low(t.author));
    return !!who && me.has(who);
  });
}

/** Content reports for a staff list: one about the caller comes without who filed it. */
export async function withoutMyReporters<T extends { target_type: string; target_id: string; author_athlete_id?: string | null }>(db: Db, caller: VerifiedCaller, rows: T[]): Promise<T[]> {
  const mine = await aboutCaller(db, caller, rows.map((r) => ({ type: r.target_type, id: String(r.target_id), author: low(r.author_athlete_id) })));
  return rows.map((r, i) => (mine[i] ? { ...r, reporter_athlete_id: null } : r));
}

/** The same for the reports that were filed as feedback; ordinary feedback is left alone. */
export async function feedbackWithoutMyReporters<T extends Row>(db: Db, caller: VerifiedCaller, rows: T[]): Promise<T[]> {
  const filed = rows.flatMap((row, at) => {
    const r = contentReportOf(row.context);
    return r ? [{ at, target: { type: r.targetType, id: r.targetId, author: r.authorId } }] : [];
  });
  const mine = await aboutCaller(db, caller, filed.map((f) => f.target));
  const hide = new Set(filed.filter((_, i) => mine[i]).map((f) => f.at));
  return rows.map((row, at) => (hide.has(at) ? {
    ...row, athlete_id: null, athlete_name: 'Anonymous', athlete_email: null, group_name: null,
    context: Object.fromEntries(Object.entries(row.context as Row).filter(([k]) => REPORT_FIELDS.includes(k))),
  } : row));
}
