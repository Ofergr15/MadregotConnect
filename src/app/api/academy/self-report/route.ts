import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { parseSelfReport, type SelfReport } from '@/lib/academy/self-report';
import { isCalendarDate } from '@/lib/calendar-date';
import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { saveReport } from '@/lib/academy/self-report-server';

export const dynamic = 'force-dynamic';

// The longest window GET answers (the native trainee home asks for one plan week).
const MAX_RANGE_DAYS = 62;
const DAY_MS = 86_400_000;

/**
 * GET /api/academy/self-report?from=YYYY-MM-DD&to=YYYY-MM-DD → { reports: SelfReport[] }
 * The native trainee home's prefill (b22 academy-pack contract §2). SELF ONLY, as POST: the verified
 * caller's own rows, never anybody else's (no athleteId is read). Window ≤ 62 days. 503
 * migration_pending before 188. Before this handler the route answered 405 to every native load.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'athlete account required' }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const from = params.get('from');
    const to = params.get('to');
    if (!isCalendarDate(from) || !isCalendarDate(to)) {
      return NextResponse.json({ error: 'from and to must be YYYY-MM-DD' }, { status: 400 });
    }
    const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
    if (span < 0 || span > MAX_RANGE_DAYS) {
      return NextResponse.json({ error: `range must be 0-${MAX_RANGE_DAYS} days` }, { status: 400 });
    }
    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('academy_trainee_reports')
      .select('workout_date, activity_id, rpe, effort, pain, pain_area, pain_level, note')
      .eq('athlete_id', caller.athleteId)
      .gte('workout_date', from)
      .lte('workout_date', to)
      .order('workout_date', { ascending: true })
      // A day may hold two, one for each run: always in the order they were written.
      .order('created_at', { ascending: true });
    if (error) {
      if (isMissingColumn(error) || /relation .* does not exist|academy_trainee_reports/.test(error.message || '')) {
        return NextResponse.json({ error: 'migration_pending' }, { status: 503 });
      }
      return NextResponse.json({ error: 'read failed' }, { status: 500 });
    }
    const reports = ((data ?? []) as ReportRow[]).map(toReport);
    // `perRun`: every day asked for keeps a report for each run. Absent: one report is the day's.
    const perRun = tellsWorkoutsApart(from) && await clubSwitchOn('academy_report_per_run', supabase);
    return NextResponse.json({ reports: caller.viewingAsBy ? reports.map(withoutPain) : reports, ...(perRun ? { perRun: true as const } : {}) });
  } catch {
    return NextResponse.json({ error: 'self-report failed' }, { status: 500 });
  }
}

/** "View as": not said is null, never "no pain", and the words that came with a pain stay out (lib/feedback/pain-view.ts). */
const withoutPain = (r: SelfReport) => ({ ...r, pain: null, painArea: null, painLevel: null, note: r.pain ? '' : r.note, painHidden: true as const });

interface ReportRow {
  workout_date: string;
  activity_id: string | null;
  rpe: number;
  effort: SelfReport['effort'];
  pain: boolean | null;
  pain_area: string | null;
  pain_level: number | null;
  note: string | null;
}

function toReport(r: ReportRow): SelfReport {
  return {
    workoutDate: String(r.workout_date),
    activityId: r.activity_id ?? null,
    rpe: Number(r.rpe),
    effort: r.effort ?? null,
    pain: r.pain === true,
    painArea: r.pain_area ?? null,
    painLevel: r.pain_level ?? null,
    note: r.note ?? '',
  };
}

/**
 * POST /api/academy/self-report — the trainee's RPE / effort / pain for one workout.
 * SELF ONLY: identity is the verified caller; staff cannot write a trainee's report and
 * any athleteId in the body is ignored. 503 migration_pending before 188.
 * One report a day. On a day whose two workouts are told apart (SECOND_WORKOUT_FROM; not one that is only shown), one for each run (switch
 * academy_report_per_run). While it is off, or the table still keeps one a day, a report about another run is refused
 * (409 other_run_reported) and the first one stays.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'athlete account required' }, { status: 403 });
    const parsed = parseSelfReport(await request.json().catch(() => null));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const r = parsed.report;
    const supabase = createServerClient();
    const { data: me, error: readError } = await supabase.from('athletes').select('is_academy').eq('id', caller.athleteId).maybeSingle<{ is_academy: boolean | null }>();
    if (readError) throw readError;
    if (!me?.is_academy) return NextResponse.json({ error: 'academy trainees only' }, { status: 403 });
    const row = {
      athlete_id: caller.athleteId, workout_date: r.workoutDate, activity_id: r.activityId, rpe: r.rpe, effort: r.effort,
      pain: r.pain, pain_area: r.painArea, pain_level: r.painLevel, note: r.note, read_at: null,
    };
    const { error, otherRun } = await saveReport(supabase, row,
      !tellsWorkoutsApart(r.workoutDate) ? 'day' : await clubSwitchOn('academy_report_per_run', supabase) ? 'run' : 'first');
    if (otherRun) return NextResponse.json({ error: 'other_run_reported', code: 'other_run_reported' }, { status: 409 });
    if (error) {
      if (isMissingColumn(error) || /relation .* does not exist|academy_trainee_reports/.test(error.message || '')) {
        return NextResponse.json({ error: 'migration_pending' }, { status: 503 });
      }
      return NextResponse.json({ error: 'save failed' }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (error: any) {
    return NextResponse.json({ error: 'self-report failed' }, { status: 500 });
  }
}
