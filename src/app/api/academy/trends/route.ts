import { NextResponse } from 'next/server';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { COACH_ID } from '@/lib/constants';
import { activityWeekOfPlanWeek, activityWeekStart, israelToday, planWeekStartOf } from '@/lib/utils';
import { weekChoiceOf } from '@/lib/week-choice';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { buildTrend, traineesByMonth, trendWeeks, type TrendWeek } from '@/lib/academy/trends';
import { isOnlineTrainee, type AcademyTrack } from '@/lib/academy/online';
import { isRosterTrainee } from '@/lib/academy/report';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const MAX_WEEKS = 12;

interface Trainee {
  id: string; is_academy: boolean | null; approved: boolean | null; status: string | null;
  academy_joined_on?: string | null; academy_track?: string | null;
}

/**
 * GET /api/academy/trends?weeks=12 — the academy home's chart: trainees, plan
 * completion and km for each of the last N plan weeks (lib/academy/trends.ts).
 *
 * Scoped like everything else: the manager gets the academy, a coach their own
 * trainees. Kilometres are bucketed by the Monday activity week inside each plan
 * week, exactly as /api/academy/members counts "ק״מ השבוע", so the chart's last
 * bar and the number above it agree. Completion is the same adherence report the
 * overview reads, once per week, all weeks in parallel.
 *
 * `counts=1` (ניהול › אקדמיה in the app) adds each week's `planned` and `completed`, and `months`: today's trainees by the end of
 * each of the last 6 months. Without it the answer is as it was. Also `tracks`: the same weeks and months for `frontal` (TEAMS) and
 * for `online` apart, and the ids in `online`. A person is in the track they are in today, in every week; nobody chose = `frontal`.
 * No `tracks` = the track could not be read, which is not "nobody online".
 *
 * `week=plan`: the km are the plan week's own Sunday to Saturday.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const choice = weekChoiceOf(request);
    const visible = await visibleTraineeIds(caller, request, { orThrow: true });
    const count = Math.min(MAX_WEEKS, Math.max(2, Number(new URL(request.url).searchParams.get('weeks')) || MAX_WEEKS));
    const counts = new URL(request.url).searchParams.get('counts') === '1';
    const weeks = trendWeeks(planWeekStartOf(), count);

    const supabase = createServerClient();
    const COLS = 'id, is_academy, approved, status, academy_joined_on';
    const read = (cols: string) => supabase.from('athletes').select(cols).eq('coach_id', COACH_ID);
    // The track's column is migration 411: without it the answer has no `tracks`, and everything else stands.
    const withTrack = counts ? await read(`${COLS}, academy_track`) : null;
    const tracked = !!withTrack && !withTrack.error;
    const athRes = withTrack && !(withTrack.error && isMissingColumn(withTrack.error)) ? withTrack : await read(COLS);
    if (athRes.error && !isMissingColumn(athRes.error)) throw athRes.error;
    const members = ((athRes.error ? [] : athRes.data || []) as unknown as Trainee[])
      .filter((a) => isRosterTrainee(a) && (!visible || visible.has(a.id)));
    const ids = members.map((a) => a.id);
    const online = new Set(tracked ? members.filter((a) => isOnlineTrainee(a)).map((a) => a.id) : []);
    const trackOfId = (id: string): AcademyTrack => (online.has(id) ? 'online' : 'frontal');

    // The activity weeks the chart spans, and which plan week each belongs to.
    const planOfActivityWeek = new Map(weeks.map((w) => [choice.plan ? w : activityWeekOfPlanWeek(w), w]));
    const from = [...planOfActivityWeek.keys()].sort()[0];

    const runsRead = (async () => {
      const out: Array<{ weekStart: string; meters: number; track: AcademyTrack }> = [];
      if (!ids.length) return out;
      // Ordered by id: without a total order each page may come back in a different
      // order, so a walk past 1000 rows counted some runs twice and others never.
      const rows = await fetchAllRows<{ athlete_id: string; distance: number | null; start_time: string | null; activity_type?: string | null }>((f, t) => supabase
        .from('athlete_activities')
        .select('athlete_id, distance, start_time, activity_type')
        .in('athlete_id', ids)
        .gte('start_time', `${from}T00:00:00`)
        .order('id')
        .range(f, t));
      for (const r of rows) {
        if (!isRunActivityType(r.activity_type)) continue;   // runs only (#82)
        const plan = r.start_time ? planOfActivityWeek.get(activityWeekStart(r.start_time, choice.startDay)) : undefined;
        if (plan) out.push({ weekStart: plan, meters: Number(r.distance) || 0, track: trackOfId(r.athlete_id) });
      }
      return out;
    })();

    const adherenceRead = Promise.all(weeks.map(async (weekStart) => {
      const report = await computeAcademyWeekAdherence({ weekStart }).catch((err: unknown) => {
        console.error('academy trends: week not graded:', weekStart, errorCode(err));
        return null;
      });
      if (!report) return [weekStart, null] as const;
      let planned = 0, completed = 0;
      const by = { frontal: { planned: 0, completed: 0 }, online: { planned: 0, completed: 0 } };
      for (const a of report.athletes) {
        if (visible && !visible.has(a.athleteId)) continue;
        const week = a.week.all ?? a.week;
        planned += week.plannedCount ?? 0;
        completed += week.completedCount ?? 0;
        const mine = by[trackOfId(a.athleteId)];
        mine.planned += week.plannedCount ?? 0;
        mine.completed += week.completedCount ?? 0;
      }
      return [weekStart, { planned, completed, by }] as const;
    }));

    const [runs, adherence] = await Promise.all([runsRead, adherenceRead]);
    const joined = members.map((a) => ({ joinedOn: a.academy_joined_on ?? null, track: trackOfId(a.id) }));
    const series: TrendWeek[] = buildTrend({
      weeks,
      members: joined,
      runs,
      adherence: new Map(adherence),
      counts,
    });
    const trackOnly = (t: AcademyTrack) => {
      const mine = joined.filter((m) => m.track === t);
      return {
        weeks: buildTrend({ weeks, members: mine, runs: runs.filter((r) => r.track === t), adherence: new Map(adherence.map(([w, a]) => [w, a && a.by[t]])), counts }),
        months: traineesByMonth(israelToday(), mine),
      };
    };
    const tracks = tracked ? { frontal: trackOnly('frontal'), online: trackOnly('online'), onlineIds: [...online] } : null;
    return NextResponse.json({ weeks: series, ...(tracks ? { tracks } : {}), ...(counts ? { months: traineesByMonth(israelToday(), joined) } : {}), scope: visible ? 'coach' : 'academy', ...choice.echo });
  } catch (error) {
    console.error('Academy trends error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the trends' }, { status: 500 });
  }
}
