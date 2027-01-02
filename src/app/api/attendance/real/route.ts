import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { activeRoster, people, presenceBetween, sessionsBetween } from '@/lib/attendance/real-server';
import { onlineApart } from '@/lib/academy/online-apart';
import { isCalendarDate } from '@/lib/calendar-date';
import { newestMarks } from '@/lib/attendance/newest-mark';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


/**
 * GET /api/attendance/real?from=YYYY-MM-DD&to=YYYY-MM-DD — staff only.
 * The team sessions in the range: who ran together (lib/attendance/together.ts), the
 * groups as they ran, and who had said they'd come; with everyone's face and pack.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !caller.isStaff) return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const from = q.get('from') || '', to = q.get('to') || '';
  if (!isCalendarDate(from) || !isCalendarDate(to) || from > to) return NextResponse.json({ error: 'from and to required' }, { status: 400 });
  // At most ~10 weeks: each held day reads one morning of routes.
  if (Date.parse(to) - Date.parse(from) > 75 * 86_400_000) return NextResponse.json({ error: 'range too long' }, { status: 400 });
  try {
    const db = createServerClient();
    const today = israelToday();
    const [sessions, folk, coachMarks, roster, newest, online] = await Promise.all([
      sessionsBetween(db, from, to, today), people(db), presenceBetween(db, from, to), activeRoster(db), newestMarks(db, from, to), onlineApart(db),
    ]);
    for (const p of Object.values(folk)) if (p.academy && online.has(p.id)) p.online = true;
    for (const e of roster?.academy ?? []) if (online.has(e.id)) e.online = true;
    // From the rule's first day on: the newest mark by hand, a coach's or a pack leader's.
    const presence = coachMarks && newest
      ? { ...coachMarks, ...Object.fromEntries([...newest.days].map(([date, d]) => [date, Object.fromEntries(d.hand)])) }
      : coachMarks;
    // Per session: the coach's marks (migration 197; null before it is applied) as
    // `presence: {athleteId: boolean}`, who/when in `presenceMarks`, and the active roster
    // so a coach can mark someone who neither ran nor RSVP'd.
    const days = sessions.map((d) => {
      const marks = presence ? presence[d.date] ?? {} : null;
      return {
        ...d,
        presence: marks && Object.fromEntries(Object.entries(marks).map(([id, m]) => [id, m.present])),
        presenceMarks: marks && Object.fromEntries(Object.entries(marks).map(([id, m]) => [id, { markedBy: m.markedBy, markedAt: m.markedAt, groupLabel: m.groupLabel }])),
        roster,
      };
    });
    const ids = new Set([
      ...days.flatMap((d) => [...d.came, ...d.said]),
      ...Object.values(presence ?? {}).flatMap((byAthlete) => Object.keys(byAthlete)),
    ]);
    const active = Object.values(folk).filter((p) => p.active);
    return NextResponse.json({
      today,
      days,
      people: Object.fromEntries([...ids].filter((id) => folk[id]).map((id) => [id, folk[id]])),
      // How many each pack (and the academy) has, for "6.8 of 10".
      sizes: {
        1: active.filter((p) => p.pack === 1 && !p.academy).length,
        2: active.filter((p) => p.pack === 2 && !p.academy).length,
        3: active.filter((p) => p.pack === 3 && !p.academy).length,
        ...(active.some((p) => p.pack === 4 && !p.academy) ? { 4: active.filter((p) => p.pack === 4 && !p.academy).length } : {}),
        academy: active.filter((p) => p.academy).length,
        // Of the academy's: how many of them are not expected (`academy_online_apart`).
        ...(online.size ? { online: active.filter((p) => p.online).length } : {}),
      },
    });
  } catch (err) {
    console.error('attendance/real failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read attendance' }, { status: 500 });
  }
}
