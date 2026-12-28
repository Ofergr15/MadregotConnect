import { NextResponse } from 'next/server';
import { israelToday } from '@/lib/utils';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { mayCoach } from '@/lib/academy/pairing-server';
import { computeAcademyWeekAdherence, type WorkoutAdherenceRow } from '@/lib/academy/report';
import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { boardRow, monthDates, monthDays, monthSummary, type MonthBoardPayload, type MonthOther } from '@/lib/academy/board';
import { loadRaceDate } from '@/lib/academy/load-server';
import { weekStartOf } from '@/lib/academy/pmc';
import { shiftDate } from '@/lib/academy/load';
import { loadPlanBasis, loadThresholds } from '@/lib/academy/book-server';
import { sessionSize } from '@/lib/academy/book-steps';
import { rowWithoutPackPaces } from '@/lib/academy/pack-pace';
import { DISPLAY_REFERENCE } from '@/lib/academy/plan-basis';
import { loadAthleteFeeds } from '@/lib/academy/data-feed-server';
import { feedBroken } from '@/lib/academy/data-feed';
import { loadNoDataIds, NEVER_CAME } from '@/lib/academy/no-data-server';
import { weeksWithNoPlan } from '@/lib/academy/own-week';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * GET /api/academy/month?athleteId=…&month=YYYY-MM — the month board (trainee-experience-v2
 * screen 3): every day of the month with the colour of its session, the race day, and the
 * line under the grid, counted from the grid (lib/academy/board.ts).
 *
 * Graded week by week with `computeAcademyWeekAdherence` and `boardRow`, exactly as the
 * week board grades its rows, so a day is the same colour in both. The weekly ⚡ bars
 * under the grid come from /api/academy/load, not from here.
 *
 * WHO: `mayCoach` — the trainee, their coaches, the manager.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId') || '';
    const today = israelToday();
    const asked = searchParams.get('month');
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    if (asked && !MONTH.test(asked)) return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 });
    const month = asked || today.slice(0, 7);

    const { denied, caller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;
    if (!(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // The Sunday weeks the month touches (4 to 6), graded in parallel.
    const dates = monthDates(month);
    const weeks: string[] = [];
    for (let w = weekStartOf(dates[0]); w <= dates[dates.length - 1]; w = shiftDate(w, 7)) weeks.push(w);
    const supabase = createServerClient();
    const noDataP = loadNoDataIds(supabase, [athleteId], today);
    const [graded, raceDate, thresholds, me, feeds] = await Promise.all([
      Promise.all(weeks.map(weekStart => computeAcademyWeekAdherence({ weekStart, onlyAthleteId: athleteId, keepDetail: true, showSecond: true }))),
      loadRaceDate(supabase, athleteId),
      // The sizes only; a failure here grades on the adherence row's own estimate.
      loadThresholds(supabase, [athleteId]).catch(() => ({} as Record<string, number | null>)),
      // The excuses only; a read that fails grades every day as before.
      Promise.resolve().then(() => supabase.from('athletes').select('academy_joined_on, group_id').eq('id', athleteId).maybeSingle())
        .catch(() => ({ data: null, error: true })),
      loadAthleteFeeds(supabase, athleteId),
    ]);
    // The report may grade a trainee with no pack and no week of their own by the club's. None of that is drawn (`month_no_club_week`):
    // the runs its workouts took are runs beside a plan, each once.
    const group = me.error ? null : me.data as { group_id?: string | null } | null;
    const noPlan = group?.group_id === null && await clubSwitchOn('month_no_club_week', supabase) ? await weeksWithNoPlan(supabase, athleteId, group, weeks) : new Set<string>();
    const reports = graded.map((r, i) => (!noPlan.has(weeks[i]) ? r : { ...r, athletes: r.athletes.map((a) => ({ ...a, week: { ...a.week, workouts: [], sameDay: [],
      unmatched: [...new Map([...(a.week.unmatched ?? []), ...a.week.workouts.flatMap((w) => (w.actual ? [w.actual] : []))].map((run) => [String(run.id), run])).values()] } })) }));
    // The week board's excuses (board.ts rowExcuse): before joining, optional, no data.
    const joinedOn = me.error ? null : ((me.data as { academy_joined_on?: string | null } | null)?.academy_joined_on ?? null)?.slice(0, 10) ?? null;
    const feedLostOn = (await noDataP).has(athleteId) ? NEVER_CAME : feedBroken(feeds.run) && feeds.run.days != null ? shiftDate(today, -feeds.run.days) : null;
    const thresholdSec = thresholds[athleteId] ?? null;
    // Each week sized the way its week board sizes it (whose paces the steps are in), so a
    // day cannot be green here and yellow in its week.
    const bases = await Promise.all(weeks.map((weekStart, i) => ((reports[i].athletes[0]?.week.workouts ?? []).length
      ? loadPlanBasis(supabase, athleteId, weekStart, thresholdSec).catch(() => null)
      : Promise.resolve(null))));

    const readRows = (list: (r: (typeof reports)[number]) => WorkoutAdherenceRow[]) => reports
      .flatMap((r, i) => list(r).map(row => ({ row: bases[i]?.packsUnclear ? rowWithoutPackPaces(row) : row, basis: bases[i] })))
      .filter(({ row }) => row.date.startsWith(month))
      .map(({ row, basis }) => {
        const optional = !!row.detail?.workout.optional;
        const referenceSec = basis?.referenceSec ?? thresholdSec ?? DISPLAY_REFERENCE;
        const judged = boardRow(row, today, sessionSize(row.detail?.workout.steps, referenceSec, basis?.drawAtSec ?? referenceSec), {
          optional, joinedOn, feedLostOn,
        });
        return { date: row.date, name: row.name, color: row.notJudged ? 'grey' as const : judged.compliance.color, actualM: judged.actualM, excuse: judged.excuse, optional, notJudged: !!row.notJudged };
      });
    const sessions = readRows((r) => r.athletes[0]?.week.workouts ?? []);
    // The days' other workouts (same-day.ts): under their day, each with its own colour. Their km are in `unplanned`, as every run no row claimed.
    const others = readRows((r) => r.athletes[0]?.week.sameDay ?? []).filter((s) => s.excuse !== 'beforeJoin').map((s): MonthOther => ({
      date: s.date, name: s.name, color: s.color,
      ...(s.optional ? { optional: true as const } : {}), ...(s.notJudged ? { notJudged: true as const } : {}),
    }));
    const unplanned = reports.flatMap(r => (r.athletes[0]?.week.unmatched ?? []).map(a => ({ date: a.date, distanceM: a.distance || 0 })));
    const days = monthDays({ month, today, sessions, unplanned, raceDate });
    const unsure = new Set(sessions.filter((s) => s.notJudged && s.excuse !== 'beforeJoin').map((s) => s.date));
    const body: MonthBoardPayload = {
      month,
      today,
      days: days.map(({ date, color, race, today: isToday, ran }) => {
        const sameDay = others.filter((o) => o.date === date).map(({ name, color: its, optional, notJudged }) => ({ name, color: its, ...(optional ? { optional } : {}), ...(notJudged ? { notJudged } : {}) }));
        return { date, color, race, today: isToday, ...(ran ? { ran } : {}), ...(unsure.has(date) ? { notJudged: true as const } : {}), ...(sameDay.length ? { sameDay } : {}) };
      }),
      summary: monthSummary(days, others.filter((o) => tellsWorkoutsApart(o.date) && !o.optional && !o.notJudged)),
    };
    return NextResponse.json(body);
  } catch (error) {
    console.error('academy month error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the month' }, { status: 500 });
  }
}
