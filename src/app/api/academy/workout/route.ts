import { gpsWithheld, youthAthleteIds } from '@/lib/youth/world';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { formatActivityTime, israelToday } from '@/lib/utils';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerMaySeePainAnswer } from '@/lib/feedback/pain-answer-readers';
import { mayCoach } from '@/lib/academy/pairing-server';
import { computeAcademyWeekAdherence, sundayOf } from '@/lib/academy/report';
import { buildWorkoutSheet } from '@/lib/academy/workout-sheet';
import { loadNoDataIds } from '@/lib/academy/no-data-server';
import { toRoute } from '@/lib/feed/project';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { MAX_HR_DAYS, shiftDate, type LoadActivity, type TestPoint } from '@/lib/academy/load';
import { ACTIVITY_LOAD_COLUMNS, activityLoadBreakdown, loadTestsFor, maxHrNow, readAll } from '@/lib/academy/load-server';
import { buildWorkoutExtras, personalRecord, type WorkoutExtras } from '@/lib/academy/workout-extras';
import { rowWithoutPackPaces } from '@/lib/academy/pack-pace';
import type { PlanBasis } from '@/lib/academy/plan-basis';
import { loadPlanBasis } from '@/lib/academy/book-server';
import { feedbackKeysOf } from '@/lib/academy/board-server';
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { RECORD_DAYS, RECORD_MIN_M } from '@/lib/academy/records';
import { isCalendarDate } from '@/lib/calendar-date';
import { newestFirst, reviewOfRun, type ReviewKey } from '@/lib/academy/review-of-run';
import { isStrengthRow, loadStrengthDays, strengthRowFields, strengthVerdictsByDate } from '@/lib/academy/strength-rows-server';
import { strengthVerdicts } from '@/lib/activities/strength-adherence';
import { errorCode } from '@/lib/errors/swallowed';

/** The run as read: the load columns plus the keys and feel the extras read. NUMERIC arrives as a string. */
type WorkoutActRow = Omit<LoadActivity, 'distance' | 'duration'> & {
  id: string;
  distance?: number | string | null;
  duration?: number | string | null;
  garmin_activity_id?: number | null;
  strava_activity_id?: number | null;
  source?: string | null;
  perceived_feel?: number | null;
  perceived_rpe?: number | null;
  laps?: RunActivityRow['laps'];
};
interface FeedbackRow { feel: number | null; difficulty: number | null; pain: boolean | null; garmin_activity_id: number | string }
interface PrRunRow { id: string; start_time: string; activity_type: string | null; distance: number | string; duration: number | string; laps: RunActivityRow['laps'] }

/**
 * How far back a personal record is looked for — the PR table's own window is a season,
 * read WHOLE (paged): a cap of the newest 200 runs left a 380-run trainee's season-best
 * 3:25 out of the pool and gave a 3:40 "שיא חדש … במקום 5:20".
 */
const PR_DAYS = RECORD_DAYS;

/**
 * Screens 4, 5 and 6's additions (lib/academy/workout-extras.ts): the expected ⚡ and its
 * parts, the watch ranges, "why this pace", the plan/done/diff table, the reps against the
 * watch range, a real PR, the watch's self-evaluation and the trainee's own answer.
 * Never fails the sheet: a read that breaks here costs the extras, not the screen.
 */
async function loadExtras(
  supabase: ReturnType<typeof createServerClient>,
  input: {
    athleteId: string; date: string; row: Parameters<typeof buildWorkoutExtras>[0]['row'];
    sheet: Parameters<typeof buildWorkoutExtras>[0]['sheet']; write: boolean;
    tests: TestPoint[]; testsUnread: boolean; basis: PlanBasis | null;
  },
): Promise<WorkoutExtras | null> {
  try {
    const { athleteId, date, row, tests, basis } = input;
    const actId = row.actual?.id ?? null;
    const read = (cols: string) => supabase.from('athlete_activities').select(cols).eq('id', actId).eq('athlete_id', athleteId).maybeSingle();
    const actRes = actId
      ? await read(`${ACTIVITY_LOAD_COLUMNS}, garmin_activity_id, strava_activity_id, source, perceived_feel, perceived_rpe`).then(async (r) => (
        r.error && isMissingColumn(r.error) ? read(`${ACTIVITY_LOAD_COLUMNS}, garmin_activity_id`) : r))
      : { data: null, error: null };
    const raw = (actRes.error ? null : actRes.data) as WorkoutActRow | null;
    // PostgREST hands a NUMERIC column back as a string; the PR maths compares numbers.
    const toRun = <T extends { distance?: unknown; duration?: unknown }>(a: T) => ({ ...a, distance: Number(a.distance) || 0, duration: Number(a.duration) || 0 });
    const act = raw ? toRun(raw) : null;
    if (actRes.error) console.error('Academy workout: the run was not read:', (actRes.error as { code?: string }).code);

    const steps = row.detail?.workout.steps ?? [];
    const hasCap = steps.some(s => (s.repeatSteps?.length ? s.repeatSteps : [s]).some(x => Number(x.targetHrMaxPct) > 0));
    // records.ts: a kilometre is the shortest record (a rep), so a shorter run holds none.
    const ownBests = act ? filterQualifyingRuns([act]).length > 0 && act.distance >= RECORD_MIN_M : false;

    const [breakdown, feedbackRes, historyRes, prRes] = await Promise.all([
      act ? activityLoadBreakdown(supabase, athleteId, act, { write: input.write, tests, testsUnread: input.testsUnread }) : Promise.resolve(null),
      // The run's own key, or the -strava key it was answered under before an upgrade (U12).
      act && feedbackKeysOf(act).length
        ? supabase
          .from('workout_feedback')
          .select('feel, difficulty, pain, garmin_activity_id')
          .eq('athlete_id', athleteId)
          .in('garmin_activity_id', feedbackKeysOf(act))
          .then(r => ({
            error: r.error,
            data: ((r.data || []) as FeedbackRow[]).sort((x, y) => feedbackKeysOf(act).indexOf(Number(x.garmin_activity_id)) - feedbackKeysOf(act).indexOf(Number(y.garmin_activity_id)))[0] ?? null,
          }))
        : Promise.resolve({ data: null, error: null }),
      hasCap
        ? supabase
          .from('athlete_activities')
          .select('start_time, activity_type, max_hr')
          .eq('athlete_id', athleteId)
          .gte('start_time', `${shiftDate(israelToday(), -MAX_HR_DAYS)}T00:00:00Z`)
        : Promise.resolve({ data: null, error: null }),
      // Only a run of a kilometre or more can be a record; only then are the season's
      // other runs (with their laps) read.
      ownBests
        ? readAll<PrRunRow>((from, to) => supabase
          .from('athlete_activities')
          .select('id, start_time, activity_type, distance, duration, laps')
          .eq('athlete_id', athleteId)
          .gte('start_time', `${shiftDate(date, -PR_DAYS)}T00:00:00Z`)
          .gte('distance', RECORD_MIN_M)
          .order('start_time', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to), 200)
        : Promise.resolve({ data: null, error: null }),
    ]);
    const history = (historyRes.error ? null : historyRes.data) as Array<{ start_time: string; activity_type: string | null; max_hr: number | null }> | null;
    const others = (prRes.error ? null : prRes.data) as PrRunRow[] | null;

    const built = buildWorkoutExtras({
      row,
      sheet: input.sheet,
      date,
      tests,
      planBasis: basis,
      actualLoad: breakdown?.load ?? null,
      maxHr: history ? maxHrNow(history, israelToday()) : null,
      activity: act,
      pr: act && others ? personalRecord(act, others.map(toRun)) : null,
      ownFeedback: (feedbackRes.error ? null : feedbackRes.data) as FeedbackRow | null,
    });
    // Without the run there is no key to save an answer by: no form, and the screen can say why.
    const extras: WorkoutExtras = actRes.error ? { ...built, runUnread: true } : built;
    if (!feedbackRes.error || isSchemaMissing(feedbackRes.error)) return extras;
    // Not read (R119-03). An answer given over an empty form says "no pain" and replaces the one that is saved, so the
    // key the form saves by goes too: installed apps then draw no form, and one that knows the mark offers to read again.
    console.error('Academy workout: the saved answer was not read:', (feedbackRes.error as { code?: string }).code);
    return { ...extras, feedbackUnread: true, activity: extras.activity && { ...extras.activity, garminId: null } };
  } catch (err) {
    console.error('Academy workout extras failed (the sheet still answers):', errorCode(err));
    return null;
  }
}

export const dynamic = 'force-dynamic';


/**
 * GET /api/academy/workout?athleteId=…&date=YYYY-MM-DD[&workoutKey=…]
 *
 * One planned workout, planned vs actual — the sheet the trainee opens by tapping
 * a row on their academy home (mockup academy-plan-vs-actual). A date answers its first workout, as every installed
 * app asks; `workoutKey` answers that workout of the day, with its own run or none (404 when the day has no such key).
 * `notJudged`: the day has a run nobody matched to this workout, so it is neither done nor missed (the day's first one too).
 *
 * WHO: the trainee themselves, their own coach, and the manager — `mayCoach`, the
 * academy's 1:1 line, not `mayActFor`'s "any staff". A grade is between a runner
 * and their coach (see /api/plan-execution), and the coach's written feedback rides
 * along. Under the super user's view-as (lib/auth/view-as.ts, which covers
 * /api/academy/*) the caller IS the viewed person, so the same rule decides.
 *
 * WHAT: graded through `computeAcademyWeekAdherence` with `keepDetail` — the same
 * engine, attribution and tolerances as the home's row and the coach's compliance
 * table, so the sheet cannot disagree with the ring that opened it. The laps stay
 * here: `buildWorkoutSheet` reduces them to one point per rep or kilometre.
 *
 * Beside the sheet (screens 4/5/6 of trainee-experience-v2): `expectedLoad` +
 * `expectedParts`, `steps[].watchRange` (work steps only), `why`, `done`, `pr`,
 * `feelPrefill`, `feedback` and `activity` — see `loadExtras`. Pricing the run's ⚡ stores
 * its load (migration 142) unless the caller is viewing as someone.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId') || '';
    const date = searchParams.get('date') || '';
    const workoutKey = searchParams.get('workoutKey');
    if (!athleteId || !isCalendarDate(date)) {
      return NextResponse.json({ error: 'athleteId and date (YYYY-MM-DD) are required' }, { status: 400 });
    }

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const report = await computeAcademyWeekAdherence({
      weekStart: sundayOf(date),
      onlyAthleteId: athleteId,
      keepDetail: true,
      showSecond: true,
      ...(workoutKey ? { other: { date, workoutKey } } : {}),
    });
    const first = report.athletes[0]?.week.workouts.find((w) => w.date === date);
    // Named by its key: that one or none. The day's first in its place would also hand the screen the first one's run,
    // and the runner's answer is saved to the run the screen was handed.
    const another = !!workoutKey && first?.planned.workoutKey !== workoutKey;
    // From the start day of same-day.ts the week itself lists the day's other workouts, and says of each whether it was missed.
    const listed = (report.athletes[0]?.week.sameDay ?? []).filter((w) => w.date === date);
    const inList = another ? listed.find((w) => w.planned.workoutKey === workoutKey) : undefined;
    // As the list has it: the sheet must not say done of a workout the list can't judge.
    const other = another ? inList ?? report.athletes[0]?.other ?? null : null;
    const graded = another ? other : first;
    if (!graded) return NextResponse.json({ error: 'no workout planned that day' }, { status: 404 });

    const supabase = createServerClient();
    // FX-1: beside `sheet`, the day's kind and — on a strength day closed by a logged strength session — that
    // session's id and length (lib/academy/strength-rows-server.ts: the week's rule over all its strength rows,
    // gated on the caller's strength_training flag). Absent fields = an older payload; never fails the sheet.
    // A club week's steps are in a lane's paces: restated to the trainee's newest threshold (what the board draws them
    // at) before they are priced or given a watch range. Tests that can't be read cost the extras, not the screen.
    let testsUnread = false;
    const testsP: Promise<TestPoint[] | null> = loadTestsFor(supabase, [athleteId], () => { testsUnread = true; }).then(t => t[athleteId] || [], (err) => {
      console.error('Academy workout tests not read (the sheet still answers):', errorCode(err));
      return null;
    });
    const basisP = testsP.then(t => loadPlanBasis(supabase, athleteId, sundayOf(date), t?.length ? t[t.length - 1].thresholdSec : null))
      .catch(() => null);
    const week = report.athletes[0]?.week;
    const weekRows = week?.workouts ?? [];
    const [activityRes, feedbackRes, strengthByDate, tests, basis] = await Promise.all([
      graded.actual
        ? supabase
          .from('athlete_activities')
          .select('id, start_time, location_name, route_preview')
          .eq('id', graded.actual.id)
          .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      // The mentor's reviews of that day: one per run, so a day with two runs can hold two. A missing table (the
      // hand-applied migration 103) reads as "no feedback yet", never as an error.
      supabase
        .from('academy_workout_feedback')
        .select('note, rendered, author_id, activity_id, sent_at')
        .eq('athlete_id', athleteId)
        .eq('workout_date', date),
      strengthVerdictsByDate(supabase, athleteId, sundayOf(date), weekRows, caller.athleteId),
      testsP,
      basisP,
    ]);
    // Nobody knows whose paces the club's week is in: the sheet has none.
    const row = basis?.packsUnclear ? rowWithoutPackPaces(graded) : graded;

    const activity = activityRes.data as {
      start_time: string | null; location_name: string | null; route_preview: unknown;
    } | null;

    let feedback: { text: string; mentorName: string | null } | null = null;
    // The sheet stands without it; no review is then not "your coach wrote nothing".
    const reviewUnread = !!feedbackRes.error && !isSchemaMissing(feedbackRes.error);
    if (reviewUnread) console.error('Academy workout review not read (the sheet still answers):', errorCode(feedbackRes.error));
    const reviews = (feedbackRes.error ? [] : feedbackRes.data ?? []) as Array<{ note?: string; rendered?: string; author_id?: string } & ReviewKey>;
    // The graded run's own, else the day's, else the newest: a review of the day is never hidden.
    // Another workout of the day has only its own run's: the day's review stands on the first.
    const fb = other ? reviews.find((r) => !!r.activity_id && r.activity_id === other.actual?.id) ?? null
      : (row.actual ? reviewOfRun(reviews, row.actual.id) : null) ?? newestFirst(reviews)[0] ?? null;
    if (fb) {
      // The mentor's own sentence when they wrote one; else the rendered review
      // without its first line, which only repeats the workout's name.
      const text = (fb.note || '').trim()
        || (fb.rendered || '').split('\n').slice(1).join('\n').trim();
      if (text) {
        let mentorName: string | null = null;
        if (fb.author_id) {
          const { data: author } = await supabase.from('athletes').select('name').eq('id', fb.author_id).maybeSingle();
          mentorName = (author as { name?: string } | null)?.name ?? null;
        }
        feedback = { text, mentorName };
      }
    }

    // Y5: no map and no place name of a U21 youth's run, to anyone (staff included). Fails closed.
    const noGps = !!activity && gpsWithheld(await youthAthleteIds(supabase), caller, athleteId);
    let strengthOf = strengthByDate;
    if (other) {
      // Only a session that no row of the week has. With two strength workouts on one day nobody knows which was logged.
      const taken = new Set([...strengthByDate.values()].map((v) => v.activityId));
      const left = isStrengthRow(other) && !(first && isStrengthRow(first))
        ? (await loadStrengthDays(supabase, athleteId, sundayOf(date), caller.athleteId)).filter((s) => !taken.has(s.activityId)) : [];
      strengthOf = new Map(strengthVerdicts([date], left).map((v) => [v.plannedDate, v]));
    }
    const strength = strengthRowFields(row, strengthOf);
    const ranThatDay = [...(week?.workouts ?? []).map((w) => w.actual), ...(week?.unmatched ?? [])].some((r) => r?.date === date);
    const notJudged = !('strengthActivityId' in strength) && (!!row.notJudged || (!!other && !other.completed && !other.planned.optional && date < israelToday()
      && (inList ? !!inList.notJudged : ranThatDay || isStrengthRow(other))));
    const sheet = buildWorkoutSheet({
      row,
      tolerances: report.tolerances,
      today: israelToday(),
      noData: !row.completed && date < israelToday() && (await loadNoDataIds(supabase, [athleteId], israelToday())).has(athleteId),
      activity: activity
        ? {
          startClock: activity.start_time ? formatActivityTime(activity.start_time) : null,
          locationName: noGps ? null : activity.location_name || null,
          route: noGps ? null : toRoute(activity.route_preview),
        }
        : null,
      feedback,
    });
    if (sheet.status.kind === 'missed' && (notJudged || other?.planned.optional)) sheet.status = { kind: 'upcoming' };
    const extras = tests && await loadExtras(supabase, { athleteId, date, row, sheet, write: !caller.viewingAsBy, tests, testsUnread, basis });
    // An academy manager may open a club runner here (mayCoach) but not their pain. The answer is about a run of this week, so it is not older.
    if (extras?.feedback && !(await callerMaySeePainAnswer(supabase, caller, athleteId, `${sundayOf(date)}T00:00:00+03:00`))) {
      extras.feedback = { ...extras.feedback, pain: null, painHidden: true };
    }
    return NextResponse.json({ sheet, ...(reviewUnread ? { reviewUnread: true } : {}), ...(extras ?? {}), ...strength, ...(notJudged ? { notJudged: true } : {}),
      ...(listed.length ? { sameDay: [...(first ? [first] : []), ...listed].filter((w) => w.planned.workoutKey !== graded.planned.workoutKey).map((w) => ({ workoutKey: w.planned.workoutKey, name: w.name })) } : {}) });
  } catch (error: unknown) {
    console.error('Academy workout sheet error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the workout' }, { status: 500 });
  }
}
