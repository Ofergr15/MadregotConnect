import { randomUUID } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { notifyStaff } from '@/lib/notifications/staff';
import { filedContentReportCopy } from '@/lib/notifications/copy';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { chatReportsGoToList } from '@/lib/moderation/list-switch';
import { asksChatType, moderationUnmigrated, typeUnmigrated, typeUnmigratedResponse, CHAT_TYPES, unmigratedResponse, validateReport, UUID_RE } from '@/lib/moderation/blocks';
import { mayCloseReports, ownReport, withoutMyReporters } from '@/lib/moderation/reporter';
import { mailChatReport } from '@/lib/moderation/tech-mail';
import { nobodyKnown, tellStaff } from '@/lib/moderation/tell-staff';
import { keepWhoClosed } from '@/lib/moderation/actions';
import { maybeAutoHide } from '@/lib/moderation/auto-hide';
import { academyAuthor, dropSaid, keepSaid, phoneSaid, readSaid, saidKey, withSaid, type Said } from '@/lib/moderation/said';
import { getStreamServerClient } from '@/lib/stream/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Content reports (App Store guideline 1.2, migration 203; author_verified in 220).
 *
 * POST  { targetType, targetId, authorId?, reason, note? } → 201 { id }   (any verified member)
 * GET   ?status=open|actioned|dismissed → { reports: [...] }               (staff)
 * PATCH { id, status: 'actioned'|'dismissed' } → { ok: true }              (staff)
 *
 * The reporter comes from the JWT, never the body. The reported author is never
 * notified (staff: see lib/moderation/tell-staff) and nothing here returns the reporter to anyone but staff, and not to the one a report is about. For a feed
 * item, a comment, a run-together message or a shared workout the author is read from the row, for an academy thread message from Stream (not read = no author); for other targets that live outside
 * our DB (run chat messages, Drive photos) the body's authorId
 * is kept as a hint with author_verified = false.
 *
 * Abuse limits (QA 25.11 #5): one report per (reporter, target) — a repeat answers
 * 201 with the existing id, and opens it again when it was closed; at most REPORTS_PER_HOUR per reporter (429); staff are
 * pushed once per open target, not once per report.
 * 503 while 203 is unapplied, so the client falls back to /api/feedback. The three types of 462
 * (pack chat, run-together chat, shared workout) are taken only while `chat_reports_in_list` and `native_chat_reports_list` are both on: off = 400, like every unknown
 * type, and on before 462 is applied = the same 503. The app sends the report to /api/feedback after either, so none is lost.
 * With such a report the words of the message are kept, read by the server (lib/moderation/said). Not read, and none came from the
 * phone (`excerpt`), or nobody to erase them with: 503 as well, because the feedback queue does show them. A message that was deleted or
 * erased before the report is reported without its words. Each also goes to the technical mailbox, as from the queue (lib/moderation/tech-mail).
 */
const REASON_HE: Record<string, string> = { offensive: 'פוגעני', harassment: 'הטרדה', spam: 'ספאם', privacy: 'פרטיות', other: 'אחר' };

/** Reports one member may file in a rolling hour before the route answers 429. */
const REPORTS_PER_HOUR = 10;

type Db = ReturnType<typeof createServerClient>;

/** Where a target's author is written, for the ones that are rows of ours. */
const AUTHOR_OF: Record<string, { t: string; c: string } | undefined> = {
  feed_item: { t: 'feed_items', c: 'author_athlete_id' },
  comment: { t: 'feed_comments', c: 'athlete_id' },
  meetup_message: { t: 'run_meetup_messages', c: 'athlete_id' },
  workout_share: { t: 'workout_shares', c: 'from_athlete' },
  member_message: { t: 'member_messages', c: 'sender_id' },
};

async function resolveAuthor(db: Db, type: string, id: string, hint: string | null): Promise<{ authorId: string | null; verified: boolean }> {
  if (type === 'academy_message') { // the message itself or nobody: the phone's word could name the wrong one of the two
    const wrote = await academyAuthor(getStreamServerClient, id);
    return wrote && UUID_RE.test(wrote) ? { authorId: wrote, verified: true } : { authorId: null, verified: false };
  }
  const src = AUTHOR_OF[type];
  if (!src || !UUID_RE.test(id)) return { authorId: hint, verified: false };
  const { data, error } = await db.from(src.t).select(src.c).eq('id', id).maybeSingle();
  const found = (data as Record<string, string | null> | null)?.[src.c] ?? null;
  if (error || !found) return { authorId: hint, verified: false };
  return { authorId: found, verified: true };
}

const wordsNotKept = () => NextResponse.json({ error: 'the words of the message were not read or not kept', code: 'unavailable', migrated: false }, { status: 503 });

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'forbidden' }, { status: 403 });
    const body = await request.json().catch(() => null);
    const db = createServerClient();
    const v = validateReport(body, asksChatType(body) && await chatReportsGoToList(db));
    if (!v.ok) return NextResponse.json({ error: v.error, code: 'bad_request' }, { status: 400 });
    const input = v.value;

    // 1. Same reporter, same target → the same report. Closed meanwhile = a new one, in the same row (one row for each person and content, 226):
    // what was decided before stays in moderation_actions.
    const mine = await db.from('content_reports').select('id, status, author_athlete_id, handled_at, handled_by')
      .eq('reporter_athlete_id', caller.athleteId).eq('target_type', input.targetType).eq('target_id', input.targetId)
      .limit(1);
    if (moderationUnmigrated(mine.error)) return unmigratedResponse();
    if (mine.error) return NextResponse.json({ error: 'Failed to save report', code: 'internal' }, { status: 500 });
    const before = (mine.data?.[0] ?? null) as { id: string; status: string; author_athlete_id: string | null; handled_at: string | null; handled_by: string | null } | null;
    if (before && before.status !== 'actioned' && before.status !== 'dismissed') return NextResponse.json({ id: before.id }, { status: 201 });

    // 2. Per-reporter cap, so a loop can't fan pushes out to every staff phone.
    const since = new Date(Date.now() - 3600_000).toISOString();
    const recent = await db.from('content_reports').select('id')
      .eq('reporter_athlete_id', caller.athleteId).gte('created_at', since).limit(REPORTS_PER_HOUR);
    if (recent.error) return NextResponse.json({ error: 'Failed to save report', code: 'internal' }, { status: 500 });
    if ((recent.data?.length ?? 0) >= REPORTS_PER_HOUR) {
      return NextResponse.json({ error: 'too many reports', code: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '3600' } });
    }

    // 3. Is this target already open with staff? Then the new report is recorded but not pushed.
    const open = await db.from('content_reports').select('id')
      .eq('target_type', input.targetType).eq('target_id', input.targetId).eq('status', 'open').limit(1);
    const alreadyOpen = !open.error && (open.data?.length ?? 0) > 0;

    const chat = asksChatType(body);
    const read = chat ? await readSaid(db, getStreamServerClient, input.targetType, input.targetId, caller.athleteId) : null;
    if (read === 'not theirs') return wordsNotKept();
    // Deleted or erased by now: the report is saved with no words, the phone's neither.
    const gone = !!read && 'gone' in read;
    const said = !chat || gone ? null : (read as Said | null) ?? phoneSaid(body);
    if (chat && !gone && !said) return wordsNotKept();
    // The phone's words stay beside the phone's own author, never beside one that was checked.
    const { authorId, verified } = said?.from === 'phone' ? { authorId: input.authorId, verified: false } : read?.author && UUID_RE.test(read.author) ? { authorId: read.author, verified: true }
      : await resolveAuthor(db, input.targetType, input.targetId, input.authorId)
        .catch(() => ({ authorId: input.authorId, verified: false }));
    // Words that no account stands behind could never be erased with it.
    if (said && !authorId) return wordsNotKept();
    // The words first: a report without them is not better than the feedback queue.
    const reportId = before?.id ?? randomUUID();
    const wordsKey = said ? saidKey(authorId, reportId, caller.athleteId) : null;
    if (said && wordsKey && !(await keepSaid(db, wordsKey, said))) return wordsNotKept();
    const row = {
      ...(wordsKey ? { id: reportId } : {}),
      reporter_athlete_id: caller.athleteId,
      target_type: input.targetType,
      target_id: input.targetId,
      author_athlete_id: authorId,
      reason: input.reason,
      note: input.note,
      status: 'open',
    };
    // Atomic dedupe (226): ON CONFLICT (reporter, target) DO NOTHING. A concurrent twin gets no row back,
    // answers with the existing id and sends no push. Pre-226 there is no unique index to conflict on
    // (42P10) and pre-220 no author_verified column: fall back to the plain insert as before.
    const save = async (payload: Record<string, unknown>) => {
      if (before) { // only one of several taps opens it again
        const again = await db.from('content_reports').update({ ...payload, created_at: new Date().toISOString(), handled_at: null, handled_by: null })
          .eq('id', before.id).neq('status', 'open').select('id');
        return { data: (again.data?.[0] as { id: string } | undefined) ?? null, error: again.error, created: !!again.data?.length };
      }
      const up = await db.from('content_reports')
        .upsert(payload, { onConflict: 'reporter_athlete_id,target_type,target_id', ignoreDuplicates: true })
        .select('id');
      if (!up.error) return { data: (up.data?.[0] as { id: string } | undefined) ?? null, error: null, created: !!up.data?.length };
      if ((up.error as { code?: string }).code !== '42P10') return { data: null, error: up.error, created: false };
      const ins = await db.from('content_reports').insert(payload).select('id').single();
      return { data: ins.data as { id: string } | null, error: ins.error, created: !ins.error };
    };
    let ins = await save({ ...row, author_verified: authorId ? verified : null });
    // Pre-220 there is no author_verified column: still save the report, but only a server-checked author.
    if (ins.error && isMissingColumn(ins.error, 'author_verified')) {
      ins = await save({ ...row, author_athlete_id: verified ? authorId : null });
    }
    const { error, created } = ins;
    let data = ins.data;
    if (wordsKey && !before && (error || !created)) await dropSaid(db, wordsKey);
    // Opened again on a message that is gone, or by somebody else than it said: the words from the first time go.
    const oldKey = before && created ? saidKey(before.author_athlete_id, before.id, caller.athleteId) : null;
    if (chat && oldKey && oldKey !== wordsKey) await dropSaid(db, oldKey);
    if (typeUnmigrated(input.targetType, error)) return typeUnmigratedResponse();
    if (moderationUnmigrated(error)) return unmigratedResponse();
    if (error) return NextResponse.json({ error: 'Failed to save report', code: 'internal' }, { status: 500 });
    if (!created || !data) {
      const twin = await db.from('content_reports').select('id')
        .eq('reporter_athlete_id', caller.athleteId).eq('target_type', input.targetType).eq('target_id', input.targetId)
        .limit(1);
      data = (twin.data?.[0] as { id: string } | undefined) ?? null;
      if (!data) return NextResponse.json({ error: 'Failed to save report', code: 'internal' }, { status: 500 });
      return NextResponse.json({ id: data.id }, { status: 201 });
    }

    const id = (data as { id: string }).id;
    if (before) await keepWhoClosed(db, { ...before, target_type: input.targetType, target_id: input.targetId });
    // The author is never told, the copy names neither party, and a staff member who is reported does not hear about it from us.
    const about = { type: input.targetType, authorId, reporterId: caller.athleteId };
    const alert = {
      kind: 'content_report', url: `/dashboard/settings?report=${id}`, tag: `content-report-${input.targetType}-${input.targetId}`, category: 'management' as const,
    };
    let told = alreadyOpen || await tellStaff(db, about, (who) => notifyStaff({
      ...alert, ...who,
      actorAthleteId: caller.athleteId,
      hideActor: true,   // S66 (B8): the inbox row would show the reporter's picture
      copy: (locale) =>
        nobodyKnown(about) ? filedContentReportCopy(locale, input.reason)
          : locale === 'en'
            ? { title: 'Content reported', body: `A ${input.targetType.replace(/_/g, ' ')} was reported (${input.reason}). Review within 24 hours.` }
            : { title: 'דיווח על תוכן', body: `דווח תוכן (${REASON_HE[input.reason]}) — לבדוק תוך 24 שעות.` },
    }));
    // Task 223: enough different members reported it → hidden now, staff pushed (same routing as
    // a report, same banner tag, so it replaces the report's push). Off unless switched on.
    const auto = await maybeAutoHide(db, { reportId: id, targetType: input.targetType, targetId: input.targetId });
    if (auto.hidden) {
      const heard = await tellStaff(db, about, (who) => notifyStaff({
        ...alert, ...who,
        actorAthleteId: null,
        copy: (locale) =>
          locale === 'en'
            ? { title: 'Content hidden automatically', body: `${auto.reporters} members reported a ${input.targetType.replace(/_/g, ' ')} — it is hidden until you review it. Dismissing restores it.` }
            : { title: 'תוכן הוסתר אוטומטית', body: `${auto.reporters} חברים דיווחו — התוכן מוסתר עד שתבדקו. ביטול הדיווח מחזיר אותו.` },
      }));
      told &&= heard;
    }
    // Last, and after the answer: a slow mail server holds back neither it nor the hiding. Also when no staff member could be told: with
    // nobody known behind it the mailbox may be theirs, so without the note.
    if (chat || !told) {
      const mail = () => mailChatReport(db, { type: input.targetType, reason: REASON_HE[input.reason], note: authorId ? input.note ?? null : null, authorId, always: !told });
      try { after(mail); } catch { await mail(); } // outside a request there is no "after"
    }
    return NextResponse.json({ id }, { status: 201 });
  } catch (err: unknown) {
    console.error('[moderation/report] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}

const LIST_COLUMNS = 'id, reporter_athlete_id, target_type, target_id, author_athlete_id, reason, note, status, created_at, handled_at';

export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const status = new URL(request.url).searchParams.get('status') || 'open';
  if (!['open', 'actioned', 'dismissed'].includes(status)) return NextResponse.json({ error: 'invalid status', code: 'bad_request' }, { status: 400 });
  const db = createServerClient();
  const list = (cols: string) => db.from('content_reports').select(cols).eq('status', status)
    .order('created_at', { ascending: false }).limit(200);
  let { data, error } = await list(`${LIST_COLUMNS}, author_verified`);
  if (error && isMissingColumn(error, 'author_verified')) ({ data, error } = await list(LIST_COLUMNS));   // pre-220
  if (moderationUnmigrated(error)) return unmigratedResponse();
  if (error) return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });
  const reports = (data || []) as unknown as Array<{ id: string; target_type: string; target_id: string; reporter_athlete_id: string | null; author_athlete_id: string | null }>;
  return NextResponse.json({ reports: await withoutMyReporters(db, caller, await withSaid(db, reports, CHAT_TYPES, isAdminCaller(caller))) });
}

export async function PATCH(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  if (typeof body?.id !== 'string' || !UUID_RE.test(body.id)) return NextResponse.json({ error: 'invalid id', code: 'bad_request' }, { status: 400 });
  if (!['actioned', 'dismissed'].includes(body?.status)) return NextResponse.json({ error: 'invalid status', code: 'bad_request' }, { status: 400 });
  const db = createServerClient();
  const found = await db.from('content_reports').select('id, target_type, target_id').eq('id', body.id).maybeSingle();
  if (moderationUnmigrated(found.error)) return unmigratedResponse();
  if (found.error) return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });
  if (!found.data) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
  const of = found.data as { target_type: string; target_id: string };
  try {
    if (!(await mayCloseReports(db, caller, of.target_type, of.target_id))) return ownReport();
  } catch (err) {
    console.error('[moderation/report] not closed, the author was not read:', errorCode(err));
    return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });
  }
  const { data, error } = await db
    .from('content_reports')
    .update({ status: body.status, handled_at: new Date().toISOString(), handled_by: caller.athleteId })
    .eq('id', body.id).eq('status', 'open')
    .select('id');
  if (moderationUnmigrated(error)) return unmigratedResponse();
  if (error) return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });
  if (!data || data.length === 0) return NextResponse.json({ error: 'closed already', code: 'conflict' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
