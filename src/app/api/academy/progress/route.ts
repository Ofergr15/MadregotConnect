import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { mayCoach } from '@/lib/academy/pairing-server';
import { computeAthleteWeekHistory, sundayOf } from '@/lib/academy/report';
import { fetchWeeklyVolume } from '@/lib/athletes/weekly-volume';
import { loadJourneyActivities } from '@/lib/academy/me-reads';
import { journeyPlanStats } from '@/lib/academy/trainee-home';
import { pricingRows } from '@/lib/academy/coach-baseline';
import { activityWeekOfPlanWeek, getActivityWeekStart, planWeekStartOf, shiftWeekStart } from '@/lib/utils';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/** Weeks of the km chart when none are asked for, and the most that may be. */
const DEFAULT_WEEKS = 12;
const MAX_WEEKS = 52;
/** "Since joined" looks back a season at most, as the trainee home's journey does. */
const JOURNEY_WEEKS = 52;

const round1 = (meters: number) => Math.round(meters / 100) / 10;

type Db = ReturnType<typeof createServerClient>;

interface AcademyProgress {
  athleteId: string;
  isMember: boolean;
  benchmarks?: Array<{ date: string; test: string; seconds: number }>;
  zonesFrom?: { date: string; test: string } | null;
  weeklyKm?: Array<{ weekStart: string; km: number; plannedKm: number | null }>;
  sinceJoined?: { joinedOn: string | null; runs: number; km: number; planPct: number | null };
}

/** Approved benchmark results only: the same rows the club board shows every member. */
async function loadBenchmarks(supabase: Db, athleteId: string): Promise<NonNullable<AcademyProgress['benchmarks']>> {
  const read = (cols: string) => supabase.from('benchmark_results').select(cols)
    .eq('coach_id', COACH_ID).eq('athlete_id', athleteId).order('recorded_on', { ascending: true });
  let res = await read('recorded_on, test_name, time_seconds, status');
  // Migration-drift: no `status` column means every row counts as approved (benchmarks GET).
  if (res.error) res = await read('recorded_on, test_name, time_seconds');
  if (res.error) return [];
  return ((res.data || []) as unknown as Array<{ recorded_on: string | null; test_name: string | null; time_seconds: unknown; status?: string | null }>)
    .filter((r) => (r.status ?? 'approved') === 'approved' && r.recorded_on && Number(r.time_seconds) > 0)
    .map((r) => ({ date: String(r.recorded_on).slice(0, 10), test: String(r.test_name ?? ''), seconds: Number(r.time_seconds) }));
}

/** The test the paces come from: the newest approved 30-minute test, else the coach's baseline (pricingRows). */
async function loadZonesFrom(supabase: Db, athleteId: string): Promise<AcademyProgress['zonesFrom']> {
  const read = (cols: string) => supabase.from('academy_tests').select(cols)
    .eq('athlete_id', athleteId).order('test_date', { ascending: false }).limit(10);
  let res = await read('test_date, duration_sec, distance_m, excluded_reason, status, protocol');
  if (res.error) res = await read('test_date, duration_sec, distance_m, excluded_reason, protocol');
  if (res.error) return null;
  const rows = ((res.data || []) as unknown as Array<{ test_date: string; protocol?: string | null; status?: string | null; excluded_reason?: string | null }>)
    .map((t) => ({ ...t, athlete_id: athleteId }));
  const first = pricingRows(rows)[0];
  return first ? { date: String(first.test_date).slice(0, 10), test: first.protocol ?? '30min' } : null;
}

/**
 * GET /api/academy/progress?athleteId=&weeks= — the trainee "התקדמות" screen in one read
 * (design/academy-wire/server-routes.md B1, Q-167 part 1).
 *
 * Gate: `requireCallerForAthlete` (self-or-staff via `mayActFor`), then `mayCoach` for
 * anyone who is not the trainee — the trainee, one of their coaches, or the manager, as
 * /api/academy/me. Any other staff account gets 403.
 *
 * Nothing here is new to the reader: the benchmarks are the approved board rows, the zone
 * source is the test /me prices from, the planned km per week is /me's `km.weeks`, the
 * driven km is the activity-week volume, and "since joined" is /me's journey plus the
 * join date week-board already returns. `lastQuality` (the graded reps) is part 2.
 */
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const athleteId = params.get('athleteId')?.trim() || null;
    const { denied, caller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    if (caller.athleteId !== athleteId && !(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }
    const asked = Number(params.get('weeks'));
    const weeks = Number.isInteger(asked) && asked > 0 ? Math.min(asked, MAX_WEEKS) : DEFAULT_WEEKS;

    const supabase = createServerClient();
    let me = await supabase.from('athletes').select('id, is_academy, academy_joined_on')
      .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<{ id: string; is_academy: boolean | null; academy_joined_on?: string | null }>();
    if (me.error) {
      me = await supabase.from('athletes').select('id, is_academy')
        .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle<{ id: string; is_academy: boolean | null }>();
    }
    if (me.error || !me.data || !me.data.is_academy) {
      return NextResponse.json({ athleteId, isMember: false } satisfies AcademyProgress);
    }
    const joinedOn = me.data.academy_joined_on ? String(me.data.academy_joined_on).slice(0, 10) : null;

    const now = new Date();
    const currentPlanWeek = planWeekStartOf();
    const currentActivityWeek = getActivityWeekStart(now);
    const journeyFloor = shiftWeekStart(currentPlanWeek, -(JOURNEY_WEEKS - 1));
    const joinedWeek = joinedOn ? sundayOf(joinedOn) : null;
    const journeyFrom = joinedWeek && joinedWeek > journeyFloor ? joinedWeek : journeyFloor;
    // One plan week more than the chart: the oldest Monday week sits inside the Sunday before it.
    const chartFrom = shiftWeekStart(currentPlanWeek, -weeks);
    const historyFrom = chartFrom < journeyFrom ? chartFrom : journeyFrom;

    const [benchmarks, zonesFrom, history, volume, journeyActs] = await Promise.all([
      loadBenchmarks(supabase, athleteId),
      loadZonesFrom(supabase, athleteId),
      computeAthleteWeekHistory({ athleteId, fromWeek: historyFrom, toWeek: currentPlanWeek }),
      fetchWeeklyVolume(supabase, { athleteIds: [athleteId], weeks, currentWeekStart: currentActivityWeek })
        .catch((err) => { noteSwallowed('academy.progress.volume', err); return null; }),
      loadJourneyActivities(supabase, athleteId, joinedOn),
    ]);

    // The driven km per ACTIVITY week (Monday); the planned km from the PLAN week (Sunday)
    // that maps onto it (CLAUDE.md week rules) — never one week's plan against the other's runs.
    const plannedByActivityWeek = new Map(history.map((h) => [activityWeekOfPlanWeek(h.weekStart), round1(h.plannedM)]));
    const weeklyKm = (volume?.byAthlete.get(athleteId) ?? []).map((w) => ({
      weekStart: w.weekStart,
      km: round1(w.meters),
      plannedKm: plannedByActivityWeek.get(w.weekStart) ?? null,
    }));

    const { planPct } = journeyPlanStats(history.filter((h) => h.weekStart >= journeyFrom), currentPlanWeek);

    return NextResponse.json({
      athleteId,
      isMember: true,
      benchmarks,
      zonesFrom,
      weeklyKm,
      sinceJoined: { joinedOn, runs: journeyActs.runs, km: round1(journeyActs.meters), planPct },
    } satisfies AcademyProgress);
  } catch (error: unknown) {
    console.error('Academy progress error:', error);
    return NextResponse.json(internalErrorBody('Failed to load academy progress'), { status: 500 });
  }
}
