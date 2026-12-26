import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, requireStaffCaller } from '@/lib/auth/self-or-staff';
import { notifyStaff } from '@/lib/notifications/staff';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { moderationUnmigrated, unmigratedResponse, validateReport, UUID_RE } from '@/lib/moderation/blocks';
import { withoutMyReporters } from '@/lib/moderation/reporter';
import { maybeAutoHide } from '@/lib/moderation/auto-hide';

export const dynamic = 'force-dynamic';

/**
 * Content reports (App Store guideline 1.2, migration 203; author_verified in 220).
 *
 * POST  { targetType, targetId, authorId?, reason, note? } → 201 { id }   (any verified member)
 * GET   ?status=open|actioned|dismissed → { reports: [...] }               (staff)
 * PATCH { id, status: 'actioned'|'dismissed' } → { ok: true }              (staff)
 *
 * The reporter comes from the JWT, never the body. The reported author is never
 * notified (staff: see notTheAuthor) and nothing here returns the reporter to anyone but staff, and not to the one a report is about. For a feed
 * item or comment the author is read from the row; for targets that live outside
 * our DB (Stream chat / academy thread messages, Drive photos) the body's authorId
 * is kept as a hint with author_verified = false.
 *
 * Abuse limits (QA 25.11 #5): one report per (reporter, target) — a repeat answers
 * 201 with the existing id; at most REPORTS_PER_HOUR per reporter (429); staff are
 * pushed once per open target, not once per report.
 * 503 while 203 is unapplied, so the client falls back to /api/feedback.
 */
const REASON_HE: Record<string, string> = { offensive: 'פוגעני', harassment: 'הטרדה', spam: 'ספאם', privacy: 'פרטיות', other: 'אחר' };

/** Reports one member may file in a rolling hour before the route answers 429. */
const REPORTS_PER_HOUR = 10;

type Db = ReturnType<typeof createServerClient>;

async function resolveAuthor(db: Db, type: string, id: string, hint: string | null): Promise<{ authorId: string | null; verified: boolean }> {
  const src = type === 'feed_item' ? { t: 'feed_items', c: 'author_athlete_id' } : type === 'comment' ? { t: 'feed_comments', c: 'athlete_id' } : null;
  if (!src || !UUID_RE.test(id)) return { authorId: hint, verified: false };
  const { data, error } = await db.from(src.t).select(src.c).eq('id', id).maybeSingle();
  const found = (data as Record<string, string | null> | null)?.[src.c] ?? null;
  if (error || !found) return { authorId: hint, verified: false };
  return { authorId: found, verified: true };
}

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'forbidden' }, { status: 403 });
    const body = await request.json().catch(() => null);
    const v = validateReport(body);
    if (!v.ok) return NextResponse.json({ error: v.error, code: 'bad_request' }, { status: 400 });
    const input = v.value;
    const db = createServerClient();

    // 1. Same reporter, same target → the same report.
    const mine = await db.from('content_reports').select('id')
      .eq('reporter_athlete_id', caller.athleteId).eq('target_type', input.targetType).eq('target_id', input.targetId)
      .limit(1);
    if (moderationUnmigrated(mine.error)) return unmigratedResponse();
    if (mine.error) return NextResponse.json({ error: 'Failed to save report', code: 'internal' }, { status: 500 });
    if (mine.data?.length) return NextResponse.json({ id: (mine.data[0] as { id: string }).id }, { status: 201 });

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

    const { authorId, verified } = await resolveAuthor(db, input.targetType, input.targetId, input.authorId)
      .catch(() => ({ authorId: input.authorId, verified: false }));
    const row = {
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
    // A staff member who is reported does not hear about it from us. Only an author read from our own row: `authorId`
    // is what the reporter's app sent, and could keep a report from whoever it names. The only one on the list still
    // hears, or nobody would.
    const notTheAuthor = async (ids: string[]) => {
      const others = verified ? ids.filter((x) => x !== authorId) : ids;
      return others.length ? others : ids;
    };
    if (!alreadyOpen) {
      // Staff only. The author is never told, and the copy names neither party.
      await notifyStaff({
        kind: 'content_report',
        url: `/dashboard/settings?report=${id}`,
        tag: `content-report-${input.targetType}-${input.targetId}`,
        category: 'management',
        actorAthleteId: caller.athleteId,
        hideActor: true,   // S66 (B8): the inbox row would show the reporter's picture
        narrow: notTheAuthor,
        copy: (locale) =>
          locale === 'en'
            ? { title: 'Content reported', body: `A ${input.targetType.replace(/_/g, ' ')} was reported (${input.reason}). Review within 24 hours.` }
            : { title: 'דיווח על תוכן', body: `דווח תוכן (${REASON_HE[input.reason]}) — לבדוק תוך 24 שעות.` },
      });
    }
    // Task 223: enough different members reported it → hidden now, staff pushed (same routing as
    // a report, same banner tag, so it replaces the report's push). Off unless switched on.
    const auto = await maybeAutoHide(db, { reportId: id, targetType: input.targetType, targetId: input.targetId });
    if (auto.hidden) {
      await notifyStaff({
        kind: 'content_report',
        url: `/dashboard/settings?report=${id}`,
        tag: `content-report-${input.targetType}-${input.targetId}`,
        category: 'management',
        actorAthleteId: null,
        narrow: notTheAuthor,
        copy: (locale) =>
          locale === 'en'
            ? { title: 'Content hidden automatically', body: `${auto.reporters} members reported a ${input.targetType.replace(/_/g, ' ')} — it is hidden until you review it. Dismissing restores it.` }
            : { title: 'תוכן הוסתר אוטומטית', body: `${auto.reporters} חברים דיווחו — התוכן מוסתר עד שתבדקו. ביטול הדיווח מחזיר אותו.` },
      });
    }
    return NextResponse.json({ id }, { status: 201 });
  } catch (err: unknown) {
    console.error('[moderation/report] failed:', err);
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
  const reports = (data || []) as unknown as Array<{ target_type: string; target_id: string }>;
  return NextResponse.json({ reports: await withoutMyReporters(db, caller, reports) });
}

export async function PATCH(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  if (typeof body?.id !== 'string' || !UUID_RE.test(body.id)) return NextResponse.json({ error: 'invalid id', code: 'bad_request' }, { status: 400 });
  if (!['actioned', 'dismissed'].includes(body?.status)) return NextResponse.json({ error: 'invalid status', code: 'bad_request' }, { status: 400 });
  const db = createServerClient();
  const { data, error } = await db
    .from('content_reports')
    .update({ status: body.status, handled_at: new Date().toISOString(), handled_by: caller.athleteId })
    .eq('id', body.id)
    .select('id');
  if (moderationUnmigrated(error)) return unmigratedResponse();
  if (error) return NextResponse.json({ error: 'Internal error', code: 'internal' }, { status: 500 });
  if (!data || data.length === 0) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
