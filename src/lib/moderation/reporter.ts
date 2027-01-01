import { NextResponse } from 'next/server';
import { contentReportOf } from '@/lib/feedback/content-report';
import { UUID_RE } from '@/lib/moderation/blocks';
import { staffIds } from '@/lib/moderation/people';
import { isAdminCaller } from '@/lib/auth/require-admin';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import type { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;
/** `sure`: the server checked the author when the report came. */
interface Target { type: string; id: string; author: string | null; sure?: boolean }

/** The app's own fields of a content report: all that is left of `context` in a row without its reporter. */
const REPORT_FIELDS = ['kind', 'page', 'targetType', 'targetId', 'authorId', 'reason'];
const AUTHOR_OF: Record<string, { table: string; column: string } | undefined> = {
  feed_item: { table: 'feed_items', column: 'author_athlete_id' },
  comment: { table: 'feed_comments', column: 'athlete_id' },
};
const low = (v: unknown) => (typeof v === 'string' && v ? v.toLowerCase() : null);

/** Written from one person to another, or in the chat of one run: with nobody known behind it, it may be about any coach, so only an admin gets it. */
export const TWO_PERSON_TYPES: readonly string[] = ['academy_message', 'workout_share', 'run_chat_message', 'member_message'];

/** 'named me': only the reporter's phone says it is the caller. */
type About = 'me' | 'named me' | 'other' | 'nobody known' | 'not read' | 'not read, named me';
const isMine = (a: About) => a === 'me' || a === 'named me' || a === 'not read, named me';
const notRead = (a: About) => a === 'not read' || a === 'not read, named me';
/** Not in the caller's list at all: whatever is about the caller; on two people's words with nobody known, only an admin gets it. */
const leftOut = (caller: VerifiedCaller, type: string, about: About) =>
  isMine(about) || (TWO_PERSON_TYPES.includes(type) && about !== 'other' && !isAdminCaller(caller));

/** Is each of these reports about the caller? */
async function aboutCaller(db: Db, caller: VerifiedCaller, targets: Target[]): Promise<About[]> {
  const me = new Set([low(caller.athleteId), low(caller.viewingAsById)].filter((x): x is string => !!x));
  if (!targets.length) return [];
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
      console.error(`reports: the authors in ${src.table} were not read:`, errorCode(err));
      unread.add(type);
    }
  }));
  return targets.map((t) => {
    if (unread.has(t.type)) return me.has(low(t.author) ?? '') ? 'not read, named me' : 'not read';
    const ours = authors.get(`${t.type}:${t.id.toLowerCase()}`) ?? (t.type === 'profile' ? low(t.id) : null);
    const who = ours ?? low(t.author);
    return !who ? 'nobody known' : !me.has(who) ? 'other' : ours || t.sure ? 'me' : 'named me';
  });
}

interface ReportRow { target_type: string; target_id: string; author_athlete_id?: string | null; author_verified?: boolean | null; note?: string | null }
const aboutRows = (db: Db, caller: VerifiedCaller, rows: ReportRow[]) =>
  aboutCaller(db, caller, rows.map((r) => ({ type: r.target_type, id: String(r.target_id), author: low(r.author_athlete_id), sure: r.author_verified === true })));

/**
 * Content reports for a staff list. One about the caller is not in it. With nobody known, or the author not read, it may be about the caller:
 * then without who filed it and what they added, for an admin too. `noteHeld`: `note` is our line (NOTE_HELD), and not what they wrote.
 */
export async function withoutMyReporters<T extends ReportRow>(db: Db, caller: VerifiedCaller, rows: T[]): Promise<Array<T & { noteHeld: boolean }>> {
  const about = await aboutRows(db, caller, rows);
  return rows.flatMap((r, i): Array<T & { noteHeld: boolean }> => {
    if (about[i] === 'other') return [{ ...r, noteHeld: false }];
    if (leftOut(caller, r.target_type, about[i])) return [];
    const noteHeld = !!r.note && about[i] === 'nobody known';
    return [{ ...r, reporter_athlete_id: null, ...(r.note ? { note: noteHeld ? NOTE_HELD : null } : {}), noteHeld }];
  });
}

/** Stands where the reporter's note was. The staff's list keeps such texts in Hebrew, as the app writes them. */
export const NOTE_HELD = 'לא ידוע מי כתב את התוכן, ולכן ההערה לא מוצגת.';

const filedTarget = (context: unknown): Target | null => {
  const r = contentReportOf(context);
  return r && { type: r.targetType, id: r.targetId, author: r.authorId };
};
/** The app writes the note last, as a line of the text (`feedbackFallback` in its Moderation.swift). */
const withoutNote = (message: unknown, instead: string) => (typeof message === 'string' ? message.replace(/(^|\n)הערה:[\s\S]*$/, (_all, start: string) => (instead ? start + instead : '')).trimEnd() : message);

/** The same for the reports that were filed as feedback, whose note is the end of `message`; ordinary feedback is left alone, and has no `noteHeld`. */
export async function feedbackWithoutMyReporters<T extends Row>(db: Db, caller: VerifiedCaller, rows: T[]): Promise<T[]> {
  const filed = rows.flatMap((row, at) => { const target = filedTarget(row.context); return target ? [{ at, target }] : []; });
  const about = await aboutCaller(db, caller, filed.map((f) => f.target));
  const of = new Map(filed.map((f, i) => [f.at, { type: f.target.type, about: about[i] }]));
  return rows.flatMap((row, at) => {
    const r = of.get(at);
    if (!r) return [row];
    if (r.about === 'other') return [{ ...row, noteHeld: false }];
    if (leftOut(caller, r.type, r.about)) return [];
    const message = withoutNote(row.message, r.about === 'nobody known' ? NOTE_HELD : '');
    return [{
      ...row, athlete_id: null, athlete_name: 'Anonymous', athlete_email: null, group_name: null,
      ...('message' in row ? { message } : {}), noteHeld: r.about === 'nobody known' && message !== withoutNote(row.message, ''),
      context: Object.fromEntries(Object.entries(row.context as Row).filter(([k]) => REPORT_FIELDS.includes(k))),
    }];
  });
}

/** How many rows of the feedback queue the caller does not get, for the numbers beside it. Not read = none, logged: a number is not worth a screen. */
export async function feedbackLeftOut(db: Db, caller: VerifiedCaller): Promise<{ total: number; fresh: number; new: number }> {
  try {
    const { data, error } = await db.from('feedback').select('status, context').eq('context->>kind', 'content_report').order('created_at', { ascending: false }).limit(1000);
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    const about = await aboutCaller(db, caller, rows.map((r) => filedTarget(r.context)!));
    const out = rows.filter((r, i) => leftOut(caller, contentReportOf(r.context)!.targetType, about[i]));
    const fresh = out.filter((r) => r.status === 'new').length;
    return { total: out.length, new: fresh, fresh: fresh + out.filter((r) => r.status == null).length };
  } catch (err) {
    console.error('reports: the ones left out of the numbers were not read:', errorCode(err));
    return { total: 0, new: 0, fresh: 0 };
  }
}

/** Does the caller get this row of the feedback queue? */
export const inTheirFeedback = async (db: Db, caller: VerifiedCaller, row: Row) => (await feedbackWithoutMyReporters(db, caller, [row])).length > 0;

/** Is the caller an admin with no other admin or super user beside them? `named`: who does not count, as the content's reports name them. */
const onlyAdmin = async (db: Db, caller: VerifiedCaller, named: Array<string | null> = []) => {
  if (!isAdminCaller(caller) || !caller.athleteId) return false;
  const off = new Set([low(caller.athleteId), ...named]);
  return (await staffIds(db, true)).every((id) => off.has(id));
};

/**
 * May the caller close, change or delete this row of the feedback queue? Not a content report about them, unless they are the only admin. Here
 * the phone's word counts too: a row names one person, so whoever it names wrongly leaves it to the others. Throws when it was not read.
 */
export async function mayHandleFeedback(db: Db, caller: VerifiedCaller, id: unknown): Promise<boolean> {
  const { data, error } = await db.from('feedback').select('context').eq('id', id as string).maybeSingle();
  if (isMissingColumn(error, 'context')) return true; // before 093 no row says what it is
  if (error) throw error;
  const target = filedTarget((data as Row | null)?.context);
  if (!target) return true;
  const [about] = await aboutCaller(db, caller, [target]);
  if (notRead(about)) throw new Error('the author was not read');
  return !isMine(about) || onlyAdmin(db, caller);
}

/**
 * May the caller close the reports on this content? Not when one of them is about the caller, unless they are the only admin: then nobody else
 * could. A name from a phone holds an admin back only while there is another who is not named on this content: a phone could name them all.
 * Throws when it was not read.
 */
export async function mayCloseReports(db: Db, caller: VerifiedCaller, targetType: string, targetId: string): Promise<boolean> {
  const read = (cols: string) => db.from('content_reports').select(cols).eq('target_type', targetType).eq('target_id', targetId).limit(500);
  let { data, error } = await read('target_type, target_id, author_athlete_id, author_verified');
  const old = isMissingColumn(error, 'author_verified'); // before 220 only a checked author was kept
  if (old) ({ data, error } = await read('target_type, target_id, author_athlete_id'));
  if (error) throw error;
  const rows = ((data ?? []) as unknown as ReportRow[]).map((r) => (old ? { ...r, author_verified: true } : r));
  const about = await aboutRows(db, caller, rows);
  if (about.some(notRead)) throw new Error('the author was not read');
  if (about.includes('me')) return onlyAdmin(db, caller);
  return !about.includes('named me') || onlyAdmin(db, caller, rows.map((r) => low(r.author_athlete_id)));
}

/** Of these rows of the feedback queue, the ones the caller may move: not a report about them, or one whose author was not read. Throws when it was not read. */
export async function mayMoveInFeedback(db: Db, caller: VerifiedCaller, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data, error } = await db.from('feedback').select('id, context').in('id', ids);
  if (isMissingColumn(error, 'context')) return new Set(ids);
  if (error) throw error;
  const filed = ((data ?? []) as Row[]).flatMap((r) => { const target = filedTarget(r.context); return target ? [{ id: r.id as string, target }] : []; });
  const about = await aboutCaller(db, caller, filed.map((f) => f.target));
  const off = new Set(filed.filter((_, i) => isMine(about[i]) || notRead(about[i])).map((f) => f.id));
  return new Set(ids.filter((id) => !off.has(id)));
}

/** The staff's decisions, without the ones on the caller's own content, or on content whose author was not read. Throws when the reports were not read. */
export async function withoutMyContent<T extends { target_type: string; target_id: string }>(db: Db, caller: VerifiedCaller, rows: T[]): Promise<T[]> {
  if (!rows.length) return rows;
  const reports = await fetchAllRows<ReportRow>((from, to) => db.from('content_reports').select('target_type, target_id, author_athlete_id')
    .in('target_id', [...new Set(rows.map((r) => r.target_id))]).order('id').range(from, to));
  const all: ReportRow[] = [...reports, ...rows.map((r) => ({ target_type: r.target_type, target_id: r.target_id }))];
  const key = (r: ReportRow) => `${r.target_type}:${r.target_id}`;
  const about = await aboutRows(db, caller, all);
  const mine = new Set(all.filter((_, i) => isMine(about[i]) || notRead(about[i])).map(key));
  return rows.filter((r) => !mine.has(key(r)));
}
export const ownReport = () => NextResponse.json({ error: 'a report about you is closed by somebody else', code: 'own_report' }, { status: 403 });
