import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { HIDDEN_NAME, OPEN, waitingView } from '@/lib/admin/not-let-in';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { newestMarks } from '@/lib/attendance/newest-mark';
import { isIsoDate, mergeDay, presenceKeyOf, type CheckinIn, type PresenceIn } from '@/lib/attendance/checkin';

export const dynamic = 'force-dynamic';

/**
 * GET /api/attendance/checkins?date=YYYY-MM-DD (default today, Israel) — staff only.
 *
 * Who checked themselves in (practice_checkins, 352) beside what the coach marked
 * (practice_presence, 197) for that day, one row per athlete, unconfirmed check-ins first.
 * Marking stays on PUT /api/attendance/presence. Read-only. Each table degrades on its own.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const asked = new URL(request.url).searchParams.get('date');
  if (asked != null && !isIsoDate(asked)) return NextResponse.json({ error: 'date must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
  const date = asked ?? israelToday();
  const { weekStart, day } = presenceKeyOf(date);
  const db = createServerClient();
  const [c, p, newest] = await Promise.all([
    db.from('practice_checkins').select('athlete_id, group_id, checked_in_at').eq('session_date', date).limit(1000),
    db.from('practice_presence').select('athlete_id, present, group_label, marked_at').eq('week_start', weekStart).eq('day', day).limit(1000),
    newestMarks(db, date, date),
  ]);
  if ((c.error && !isMissingTable(c.error)) || (p.error && !isMissingTable(p.error))) {
    return NextResponse.json({ error: 'Failed to load check-ins', code: 'internal' }, { status: 500 });
  }
  const checkins = (c.error ? [] : c.data || []) as CheckinIn[];
  // From the rule's first day on: the newest mark by hand, a coach's or a pack leader's.
  const presence: PresenceIn[] = newest
    ? [...(newest.days.get(date)?.hand ?? [])].map(([athlete_id, m]) => ({ athlete_id, present: m.present, group_label: m.groupLabel, marked_at: m.markedAt }))
    : (p.error ? [] : p.data || []) as PresenceIn[];
  const ids = [...new Set([...checkins, ...presence].map((r) => r.athlete_id))];
  const names = new Map<string, string>();
  let view = OPEN;
  if (ids.length) {
    const { data, error } = await db.from('athletes').select('id, name, approved').in('id', ids);
    // Without it every row stands with no name, and nobody is known to wait for approval.
    if (error) return NextResponse.json({ error: 'Failed to load check-ins', code: 'internal' }, { status: 500 });
    const people = (data || []) as Array<{ id: string; name: string | null; approved: boolean | null }>;
    if (people.some((a) => a.approved === false)) view = await waitingView(db, caller);
    for (const a of people) names.set(a.id, view(a.id) === 'open' ? a.name || '' : HIDDEN_NAME);
  }
  // Whoever is a dash goes last of their part, not where the name would put them.
  const hidden = (r: { athleteId: string }) => Number(view(r.athleteId) !== 'open');
  const rows = mergeDay(checkins, presence, names).sort((a, b) => Number(b.needsConfirm) - Number(a.needsConfirm) || hidden(a) - hidden(b));
  return NextResponse.json({
    date, weekStart, day, rows,
    checkedIn: checkins.length,
    needsConfirm: rows.filter((r) => r.needsConfirm).length,
    ...(c.error ? { migrationPending: true } : {}),
  });
}
