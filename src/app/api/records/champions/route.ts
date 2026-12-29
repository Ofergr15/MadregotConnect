import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { getClubRecords } from '@/lib/prs/club-records-store';
import { boardForViewer, boardNotRead, marksUnread, readBoardMarks } from '@/lib/prs/only-me-board';
import { readHiddenPaceRuns, withoutHiddenPace } from '@/lib/prs/hidden-pace-board';
import type { RunActivityRow } from '@/lib/prs/pr-buckets';
import { periodTotalsByAthlete } from '@/lib/activities/period-totals';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { fetchWeeklyVolume } from '@/lib/athletes/weekly-volume';
import { israelToday } from '@/lib/utils';
import { currentWeekStartFor, weekChoiceOf } from '@/lib/week-choice';
import { clubRecordHistory, monthlyChampions } from '@/lib/records/board';
import { readRoster } from '@/lib/records/server';
import { recordsGate } from '@/lib/records/gate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * STUB until the plan's per-week run count is wired in: "a full week" = at least
 * this many runs in the activity week. The brief's rule is "hit the plan target
 * COUNT of runs" (never accuracy); the club plans 4–5 sessions, 3 is the floor
 * everyone's plan has.
 */
export const STREAK_TARGET_RUNS = 3;
const STREAK_WEEKS = 8;

function monthBounds(month: string) {
  const [y, m] = month.split('-').map(Number);
  const iso = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  const prev = m === 1 ? iso(y - 1, 12) : iso(y, m - 1);
  const next = m === 12 ? iso(y + 1, 1) : iso(y, m + 1);
  return { prev, start: iso(y, m), next };
}

/**
 * GET /api/records/champions?month=YYYY-MM — this month's three awards: most
 * improved (km vs last month, ≥40 km base), consistency streak (full weeks in a
 * row), new club record. No "most km". Member + `records_tab`; opt-out wins
 * nothing, hidden pace wins no record award (lib/records/board.ts). Computed per
 * request (two months of rows + the cached records snapshot) — no job, no table.
 * `week=plan`: the streak counts Sunday to Saturday weeks; the month awards don't change.
 */
export async function GET(request: Request) {
  try {
    const { out, caller } = await recordsGate(request);
    if (out) return out;
    const today = israelToday();
    const q = new URL(request.url).searchParams.get('month');
    // A real month only: `2026-13` passed a bare \d{2} and built `2026-14-01` as the upper
    // bound (`2026-00` → `2026--1-01` below), which Postgres refuses — a 500.
    const month = q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : today.slice(0, 7);
    const { prev, start, next } = monthBounds(month);
    const db = createServerClient();
    const roster = await readRoster(db, today, { keepId: caller.athleteId, viewer: caller });
    const ids = roster.map((p) => p.id);

    const rows = ids.length ? await fetchAllRows<RunActivityRow & { athlete_id: string }>((from, to) =>
      db.from('athlete_activities').select('athlete_id, start_time, distance, duration, activity_type')
        .in('athlete_id', ids).gte('start_time', prev).lt('start_time', next).order('id').range(from, to)) : [];
    // The shared year/month helper (task 256): the same month the profile and the monthly board count.
    const toKm = (m: Map<string, { meters: number }>) => new Map([...m].map(([id, t]) => [id, t.meters / 1000]));
    const monthKm = toKm(periodTotalsByAthlete(rows, { month }));
    const prevMonthKm = toKm(periodTotalsByAthlete(rows, { month: prev.slice(0, 7) }));

    const choice = weekChoiceOf(request);
    const { byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ids, weeks: STREAK_WEEKS + 1, currentWeekStart: currentWeekStartFor(choice.startDay), startDay: choice.startDay });
    const weeksHit = new Map([...byAthlete].map(([id, w]) => [id, w.slice(0, -1).map((b) => b.runs >= STREAK_TARGET_RUNS)]));

    const marksRead = readBoardMarks(db, caller); // `only_me_everywhere` (off)
    const hiddenRead = readHiddenPaceRuns(db, caller);
    const { snapshot: whole } = await getClubRecords(db, { readOnly: !!caller.viewingAsBy });
    const marks = await marksRead;
    const hiddenRuns = await hiddenRead;
    if (marksUnread(marks) || !hiddenRuns) return boardNotRead();
    const snapshot = withoutHiddenPace(await boardForViewer(db, whole, marks), hiddenRuns, caller.athleteId);
    const facts = new Map(roster.map((p) => [p.id, p]));
    const monthRecordBreaks = Object.entries(snapshot.breaks ?? {}).flatMap(([bucketKey, byA]) =>
      clubRecordHistory(new Map(Object.entries(byA)), facts)
        .filter((h) => h.improvedBy != null && h.date.slice(0, 10) >= start && h.date.slice(0, 10) < next)
        .map((h) => ({ athleteId: h.athleteId, bucketKey, seconds: h.seconds, date: h.date })));

    const champions = monthlyChampions({ people: roster, monthKm, prevMonthKm, weeksHit, monthRecordBreaks });
    return NextResponse.json({ enabled: true, month, ...champions, ...choice.echo });
  } catch (err: unknown) {
    // The log gets the real error; the caller a fixed message, never Supabase's text (T111).
    console.error('records/champions error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to compute champions'), { status: 500 });
  }
}
