import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { classifyWorkout } from '@/lib/plans/session-summary';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import type { ParsedWorkout } from '@/lib/ai/types';
import { qualityPace, qualityWeeksParam, type QualityRun } from '@/lib/profile/quality-pace';
import { internalErrorBody } from '@/lib/api-error';
import { weekChoiceOf } from '@/lib/week-choice';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const QUALITY = new Set(['intervals', 'tempo', 'fartlek']);

// GET /api/athletes/[id]/quality-pace?weeks=4|12|26[&week=plan] — Profile v5, התקדמות "קצב איכות":
// the pace of the plan's quality blocks per week (4) or month (12 / 26), lib/profile/quality-pace.ts.
// `week=plan` counts the weeks Sunday to Saturday and echoes `weekStartsOn: "sunday"` (lib/week-choice.ts).
//
// The athlete themself, staff or a super user (requireCallerForAthlete) — the runner's own
// paces, so a run's hidden-pace setting (which hides it from OTHER members) does not apply.
// The plan's word decides what is a quality run: its activity_plan_matches workout, as the
// pace-at-HR route reads it.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied } = await requireCallerForAthlete(request, id);
  if (denied) return denied;

  try {
    const weeks = qualityWeeksParam(new URL(request.url).searchParams.get('weeks'));
    const choice = weekChoiceOf(request);
    const today = israelToday();
    // The window back to the first day of its first month, and a day of slack.
    const since = addDaysToDateStr(today, -(7 * weeks + 32));
    const supabase = createServerClient();
    const acts = await fetchAllRows<{ id: string; start_time: string; activity_type: string | null; laps: unknown }>((from, to) =>
      supabase.from('athlete_activities')
        .select('id, start_time, activity_type, laps')
        .eq('athlete_id', id)
        .in('activity_type', PR_RUN_TYPES)
        .gte('start_time', `${since}T00:00:00`)
        .order('start_time', { ascending: true })
        .order('id')
        .range(from, to),
    );

    const runs: QualityRun[] = [];
    const ids = acts.map((a) => a.id);
    if (ids.length) {
      const { data: matches, error } = await supabase.from('activity_plan_matches')
        .select('activity_id, weekly_plan_id, workout_key, group_number')
        .in('activity_id', ids);
      if (error) throw error;
      const planIds = [...new Set((matches || []).map((m) => m.weekly_plan_id))];
      const { data: plans } = planIds.length
        ? await supabase.from('weekly_plans').select('id, parsed_workouts').in('id', planIds)
        : { data: [] as Array<{ id: string; parsed_workouts: unknown }> };
      const planById = new Map((plans || []).map((p) => [p.id, p.parsed_workouts]));
      const actById = new Map(acts.map((a) => [a.id, a]));
      for (const m of matches || []) {
        const w = workoutPlanForGroup(planById.get(m.weekly_plan_id), m.group_number || 2)
          ?.workouts.find((x: ParsedWorkout) => x.workoutKey === m.workout_key);
        const act = actById.get(m.activity_id);
        if (!w || !act || !QUALITY.has(classifyWorkout(w))) continue;
        runs.push({ id: act.id, start_time: act.start_time, laps: act.laps, workout: w });
      }
    }
    return NextResponse.json({ athleteId: id, ...qualityPace(runs, { today, weeks, startDay: choice.startDay }), ...choice.echo });
  } catch (err) {
    console.error('[quality-pace] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}
