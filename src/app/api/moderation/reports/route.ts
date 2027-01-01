import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { getStreamServerClient } from '@/lib/stream/server';
import { moderationUnmigrated, CHAT_TYPES, unmigratedResponse, UUID_RE } from '@/lib/moderation/blocks';
import {
  LIST_PAGE_DEFAULT, LIST_PAGE_MAX, STATUS_AFTER, auditModeration, cursorOf, hideTarget, isHideable, isPackChatTarget, parseAction, parseCursor,
} from '@/lib/moderation/actions';
import { mayCloseReports, ownReport, withoutMyReporters } from '@/lib/moderation/reporter';
import { withSaid } from '@/lib/moderation/said';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { restoreIfAutoHidden } from '@/lib/moderation/auto-hide';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };
const COLS = 'id, reporter_athlete_id, target_type, target_id, author_athlete_id, reason, note, status, created_at, handled_at, handled_by';
const ADMIN_HIDES: readonly string[] = ['group_chat_message', 'workout_share'];

/**
 * Staff moderation queue (task 185). Staff only; nothing here notifies anyone.
 *
 * GET  ?status=open|actioned|dismissed&cursor=&limit= → { reports, nextCursor }
 *      ?id=<uuid> → that report alone, whatever its status ([] = there is none): the staff's push names one.
 *      Newest first, keyset-paged. Each report carries `authorName` (only when the author was read from the content itself, else null), `reportsOnTarget` (how many reports share
 *      its target, any status, without the ones about the caller) and `hideable`. `noteHeld`: `note` is our line, not the reporter's
 *      (docs/native-contracts/content-reports.md). A report of a chat message also has `said` { text, from, photos }: what was written
 *      there, `from: 'server'`, or `'phone'` when only the reporter's phone said so; null = deleted before the report,
 *      or erased with its author. The words of a shared workout go to admins only (`saidAdminOnly`).
 * POST { reportId, action: 'dismiss'|'resolve'|'hide', note? } → { ok, action, outcome, reportsClosed }
 *      Decides on the report's TARGET: every open report on it is closed (dismissed, or actioned
 *      for resolve/hide); `hide` soft-deletes the content first (lib/moderation/actions.ts).
 *      `hide` on a pack chat message or a shared workout is for an admin only (403 admin_only); every other target as before.
 *      Never by the person it is about (403 own_report), unless they are the only admin.
 *      Audited in moderation_actions (migration 348). `dismiss` on content that was auto-hidden
 *      (task 223, lib/moderation/auto-hide.ts) restores it: outcome 'restored'.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  const id = q.get('id');
  if (id !== null && !UUID_RE.test(id)) return NextResponse.json({ error: 'invalid id', code: 'bad_request' }, { status: 400 });
  const status = q.get('status') || 'open';
  if (!['open', 'actioned', 'dismissed'].includes(status)) return NextResponse.json({ error: 'invalid status', code: 'bad_request' }, { status: 400 });
  const rawCursor = q.get('cursor');
  const cursor = parseCursor(rawCursor);
  if (rawCursor && !cursor) return NextResponse.json({ error: 'invalid cursor', code: 'bad_request' }, { status: 400 });
  const n = Number(q.get('limit'));
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, LIST_PAGE_MAX) : LIST_PAGE_DEFAULT;
  try {
    const db = createServerClient();
    const list = (cols: string) => {
      let sel = db.from('content_reports').select(cols);
      sel = id ? sel.eq('id', id) : sel.eq('status', status);
      if (cursor && !id) sel = sel.or(`created_at.lt.${cursor.at},and(created_at.eq.${cursor.at},id.lt.${cursor.id})`);
      return sel.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1);
    };
    let { data, error } = await list(`${COLS}, author_verified`);
    if (error && isMissingColumn(error, 'author_verified')) ({ data, error } = await list(COLS)); // before 220: no name
    if (moderationUnmigrated(error)) return unmigratedResponse();
    if (error) return NextResponse.json(internalErrorBody(), { status: 500 });
    const rows = (data || []) as unknown as Array<{ id: string; author_verified?: boolean | null; target_type: string; target_id: string; created_at: string; reporter_athlete_id: string | null; author_athlete_id: string | null }>;
    const page = await withoutMyReporters(db, caller, await withSaid(db, rows.slice(0, limit), CHAT_TYPES, isAdminCaller(caller)));

    const names = new Map<string, string>();
    const authors = [...new Set(page.flatMap((r) => (r.author_verified && r.author_athlete_id ? [r.author_athlete_id] : [])))];
    if (authors.length) {
      const { data: people, error: notNamed } = await db.from('athletes').select('id, name').in('id', authors);
      if (notNamed) console.error('GET /api/moderation/reports: names not read:', errorCode(notNamed));
      for (const p of (people ?? []) as Array<{ id: string; name: string | null }>) if (p.name) names.set(p.id, p.name);
    }

    // How many reports each target on this page has — one read for the page, not one per row.
    const targets = [...new Set(page.map((r) => r.target_id))];
    const counts = new Map<string, number>();
    if (targets.length) {
      const all = await fetchAllRows<{ target_type: string; target_id: string; author_athlete_id: string | null }>((from, to) => db.from('content_reports')
        .select('target_type, target_id, author_athlete_id').in('target_id', targets).order('id').range(from, to)).catch(() => []);
      for (const r of await withoutMyReporters(db, caller, all)) {
        const k = `${r.target_type}:${r.target_id}`;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
    }
    return NextResponse.json({
      reports: page.map((r) => ({ ...r, authorName: (r.author_verified && r.author_athlete_id && names.get(r.author_athlete_id)) || null, reportsOnTarget: counts.get(`${r.target_type}:${r.target_id}`) || 1, hideable: isHideable(r.target_type) && (!ADMIN_HIDES.includes(r.target_type) || isAdminCaller(caller)) })),
      nextCursor: rows.length > limit ? cursorOf(rows[limit - 1]) : null,
    }, { headers: PRIVATE });
  } catch (err) {
    console.error('GET /api/moderation/reports failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'forbidden' }, { status: 403 });
  const parsed = parseAction(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error, code: 'bad_request' }, { status: 400 });
  const { reportId, action, note } = parsed.value;
  try {
    const db = createServerClient();
    const { data: report, error } = await db.from('content_reports').select('id, target_type, target_id, status').eq('id', reportId).maybeSingle();
    if (moderationUnmigrated(error)) return unmigratedResponse();
    if (error) return NextResponse.json(internalErrorBody(), { status: 500 });
    if (!report) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    const { target_type: targetType, target_id: targetId } = report as { target_type: string; target_id: string };

    if (!(await mayCloseReports(db, caller, targetType, targetId))) return ownReport();

    let outcome: string = STATUS_AFTER[action];
    if (action === 'hide') {
      // A shared workout too: its words are erased for good.
      if (!isAdminCaller(caller) && (targetType === 'workout_share' || await isPackChatTarget(getStreamServerClient, targetType, targetId))) {
        return NextResponse.json({ error: 'Admin access required', code: 'admin_only' }, { status: 403 });
      }
      const hidden = await hideTarget(db, getStreamServerClient, targetType, targetId);
      if (hidden === 'unsupported') return NextResponse.json({ error: `a ${targetType} can't be hidden here`, code: 'bad_request' }, { status: 422 });
      outcome = hidden;
    }
    const now = new Date().toISOString();
    const { data: closed, error: closeErr } = await db.from('content_reports')
      .update({ status: STATUS_AFTER[action], handled_at: now, handled_by: caller.athleteId })
      .eq('target_type', targetType).eq('target_id', targetId).eq('status', 'open')
      .select('id');
    if (closeErr) return NextResponse.json(internalErrorBody(), { status: 500 });
    const reportsClosed = closed?.length ?? 0;
    // Task 223: dismissing reports on content that was hidden AUTOMATICALLY puts it back.
    // A staff hide is a decision and stays, and so does what somebody decided before a late dismiss: that one closes nothing.
    if (action === 'dismiss' && reportsClosed) {
      try {
        if (await restoreIfAutoHidden(db, targetType, targetId)) outcome = 'restored';
      } catch (err) { // not put back: the reports wait again
        await db.from('content_reports').update({ status: 'open', handled_at: null, handled_by: null }).in('id', (closed as Array<{ id: string }>).map((r) => r.id));
        throw err;
      }
    }

    await auditModeration(db, {
      report_id: reportId, target_type: targetType, target_id: targetId, action, outcome,
      actor_athlete_id: caller.athleteId, note, reports_closed: reportsClosed,
    });
    return NextResponse.json({ ok: true, action, outcome, reportsClosed }, { headers: PRIVATE });
  } catch (err) {
    console.error('POST /api/moderation/reports failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
