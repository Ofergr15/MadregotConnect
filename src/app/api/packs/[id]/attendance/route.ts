import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requirePackLeader } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { editableUntil, isEditable, parseMarks } from '@/lib/packs/attendance';
import { attendanceRows, loadPack, packMembers, packRegister, savedPractice } from '@/lib/packs/server';
import { forLeader } from '@/lib/packs/leader-safe';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { newestMarks } from '@/lib/attendance/newest-mark';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


type Viewer = { athleteId?: string | null; isStaff?: boolean };

async function respond(db: ReturnType<typeof createServerClient>, packId: string, date: string, viewer: Viewer) {
  const members = await packMembers(db, packId, viewer);
  const { session, rows, watchMissing, planRead } = await packRegister(db, packId, date, members);
  return {
    session: session ? { date: session.date, title: session.title, place: session.place } : null,
    editableUntil: editableUntil(date),
    rows,
    ...(watchMissing ? { watchMissing } : {}),
    ...(planRead === false ? { planRead } : {}),
  };
}

/**
 * GET /api/packs/:id/attendance?date=YYYY-MM-DD — the pack's register for one session.
 * A member with an activity within ±90 min of the session start is `present` from the watch.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await requirePackLeader(request, id);
    if (denied) return denied;
    const date = new URL(request.url).searchParams.get('date') || israelToday();
    if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
    const db = createServerClient();
    const pack = await loadPack(db, id);
    if (!pack) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return NextResponse.json(forLeader(await respond(db, id, date, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser })));
  } catch (err: any) {
    console.error('GET /api/packs/[id]/attendance error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}

/**
 * POST /api/packs/:id/attendance { date, marks: [{ athleteId, status, changed? }] } — the leader's marks
 * (source 'leader', which beats the watch). The members the watch puts at the session are stored with
 * them (source 'watch'), so the counts read elsewhere agree with this page. Refused with 409 after `editableUntil` (12:00 Israel
 * the day after) and for a future date; staff are held to the same window.
 * Where the newest mark decides (lib/attendance/newest-mark), a mark without `changed: true` is not written over a mark by hand of
 * that day, a coach's or a leader's: a page that was open since before it would make its old answer the newest.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await requirePackLeader(request, id);
    if (denied) return denied;
    if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
    const body = await request.json().catch(() => ({}));
    const date = String(body?.date || '');
    if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
    if (date > israelToday()) return NextResponse.json({ error: 'future session', code: 'future' }, { status: 409 });
    if (!isEditable(date)) {
      return NextResponse.json({ error: 'locked', code: 'locked', editableUntil: editableUntil(date) }, { status: 409 });
    }
    const db = createServerClient();
    const pack = await loadPack(db, id);
    if (!pack) return NextResponse.json({ error: 'not found' }, { status: 404 });
    // Y6: a leader can mark only the members they can see (no U21 youth).
    const members = await packMembers(db, id, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser });
    const sent = parseMarks(body?.marks, new Set(members.map((m) => m.athleteId)));
    if (!sent) return NextResponse.json({ error: 'marks must be [{ athleteId (a pack member), status }]' }, { status: 400 });
    const hand = (await newestMarks(db, date, date))?.days.get(date)?.hand;
    const marks = sent.filter((m) => m.changed || !hand?.has(m.athleteId));
    const now = new Date().toISOString();
    // Who the watch marked, as this page shows them: the last practices and the club page count stored rows only, and
    // read 13 of 14 as 1 of 14. First, and never over a row that is there, so a mark by hand (below, or of an earlier
    // or a later save) always wins; and if this fails nothing was saved. A failed read is such a failure: saved without
    // the watch, the practice would be kept as if only the ones marked by hand had come.
    const byHand = new Set(marks.map((m) => m.athleteId));
    const watched = (await attendanceRows(db, id, date, members, await savedPractice(db, date, id), { strict: true }))
      .filter((r) => r.source === 'watch' && !byHand.has(r.athleteId));
    if (watched.length) {
      const { error } = await db.from('pack_attendance').upsert(
        watched.map((r) => ({
          pack_id: id, session_date: date, athlete_id: r.athleteId, status: 'present',
          source: 'watch', watch_note: r.watchNote, marked_by: null, marked_at: now,
        })),
        { onConflict: 'pack_id,session_date,athlete_id', ignoreDuplicates: true },
      );
      if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
    if (marks.length) {
      const { error } = await db.from('pack_attendance').upsert(
        marks.map((m) => ({
          pack_id: id, session_date: date, athlete_id: m.athleteId, status: m.status,
          source: 'leader', marked_by: caller.athleteId, marked_at: now,
        })),
        { onConflict: 'pack_id,session_date,athlete_id' },
      );
      if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
    return NextResponse.json(forLeader(await respond(db, id, date, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser })));
  } catch (err: any) {
    console.error('POST /api/packs/[id]/attendance error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}
