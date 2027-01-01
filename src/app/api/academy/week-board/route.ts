import { awayById, readAway } from '@/lib/athletes/away-server';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerMaySeePainAnswer } from '@/lib/feedback/pain-answer-readers';
import { mayCoach } from '@/lib/academy/pairing-server';
import { clubVersionOf, loadClubWeek, loadPlanBasis, loadShownPacks, loadThresholds, loadTraineeWeeks } from '@/lib/academy/book-server';
import { weekVersionOf } from '@/lib/plan-builder/week-version';
import { withWeekDraft } from '@/lib/academy/week-draft';
import { extractWorkouts } from '@/lib/academy/report';
import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { computeAcademyWeekAdherence, type WorkoutAdherenceRow } from '@/lib/academy/report';
import { weekTotals } from '@/lib/academy/compliance';
import { absoluteToLibrary, fromLibrarySteps, guessKind, sessionSize, structureName } from '@/lib/academy/book-steps';
import { plannedRpeFor } from '@/lib/academy/planned-effort';
import { planOutsideFrom } from '@/lib/watch/monitor-only';
import { oneWorkPace, type WeekBoard, type WeekBoardWorkout } from '@/lib/academy/week-board';
import { boardRow, offLineOf, plannedKmEnds, plannedRangeFields, restDaysOf } from '@/lib/academy/board';
import { loadBoardMarks, readThread, rowMarks } from '@/lib/academy/board-server';
import { plannedLoad, restateOptions, restateSteps, shiftDate, thresholdOn } from '@/lib/academy/load';
import { athleteLoads, BACKFILL_DAYS } from '@/lib/academy/load-server';
import { loadStatus } from '@/lib/academy/pmc';
import { DISPLAY_REFERENCE, forNoTest, planPaceBasis } from '@/lib/academy/plan-basis';
import { planEstimateOptions } from '@/lib/plans/step-estimate';
import type { ParsedWorkout } from '@/lib/ai/types';
import { readAthleteFeeds } from '@/lib/academy/data-feed-server';
import { feedBroken } from '@/lib/academy/data-feed';
import { loadNoDataIds, NEVER_CAME } from '@/lib/academy/no-data-server';
import { loadTestState } from '@/lib/academy/test-state';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { planRowsFilter } from '@/lib/plans/scope';
import { rowWithoutPackPaces, workoutWithoutPackPaces } from '@/lib/academy/pack-pace';
import { plansForRunner } from '@/lib/plans/given-plan';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { clubWeekOffered } from '@/lib/academy/club-week-copy';
import { withoutClubWeeksNotTheirs } from '@/lib/plans/club-week';
import { isManualPlan, noClubWeekIds } from '@/lib/plans/scope-server';
import { clubOlderSent } from '@/lib/watch/older-version';
import { clubRowOnWatch, sentColumns, sentField, watchDates, watchKeys, type SentRow, type SentTimes } from '@/lib/academy/day-cards';
import { isCalendarDate } from '@/lib/calendar-date';
import { strengthRowFields, weekStrength } from '@/lib/academy/strength-rows-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { PAST_DAYS_STAY } from '@/lib/watch/send-words';
import { loadWeekMonitoring, monitoredTrainees } from '@/lib/academy/monitoring-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


/**
 * The reps' pace, but only when it was read off the WORK. On a session cut short the effort
 * search can come back with the warmup as its first verifiable block (`workPaceOf` takes the
 * first), and "the reps at 5:30" beside a 4:05 target is a false alarm about the one
 * session that matters. Trusted when its band is the work band the plan states.
 */
function workPaceOfRow(row: { workPace?: { actual: number; min: number; max: number } | null; pace: { plannedMin: number | null } }): number | null {
  const wp = row.workPace;
  if (!wp) return null;
  if (row.pace.plannedMin != null && Math.abs(wp.min - row.pace.plannedMin) > 10) return null;
  return wp.actual;
}

/**
 * GET /api/academy/week-board?athleteId=…&weekStart=YYYY-MM-DD — screen 4 of the book v3.
 *
 * One trainee's week, Sunday to Saturday, as the trainee AND the coach see it: every
 * planned workout with its compliance colour (lib/academy/compliance.ts), the week's
 * planned-versus-done totals, whether each session reached the watch, and the steps of each
 * so the next one can draw its profile and the workout screen can print it.
 *
 * Graded by `computeAcademyWeekAdherence`, the engine the home's rows and the
 * plan-vs-actual sheet use, so the strip cannot disagree with the sheet it opens. Each
 * row is graded by lib/academy/board.ts `boardRow`, which the month grid uses as well.
 *
 * Trainee-experience v2 (screen 2) adds, all optional so the coach's screen and an older
 * client read the same payload: the ⚡ of every run and of every planned session and the
 * week's two totals, the "▼ 6.2 ק״מ במקום 8" line, the footer marks (lib/academy/
 * board-server.ts), the rest days, and whether the load numbers are trusted yet. Pricing
 * a run with no stored load writes it (migration 142), except under view-as.
 *
 * WHO: `mayCoach` — the trainee, their coach, the manager.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId') || '';
    const asked = searchParams.get('weekStart') || '';
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    const weekStart = planWeekStartOf(isCalendarDate(asked) ? asked : null);
    const weekEnd = addDaysToDateStr(weekStart, 6);

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const supabase = createServerClient();
    const today = israelToday();
    const canPlan = caller.athleteId !== athleteId && (caller.isStaff || caller.isSuperUser);
    // The loads of a run that has none stored yet are priced on the way (bounded, and
    // never written under view-as), as /api/academy/load does — one history, so the ⚡ tile
    // and the month's bars are the same numbers. A failure costs the ⚡, not the week.
    const loadsP = athleteLoads(supabase, athleteId, { since: shiftDate(today, -BACKFILL_DAYS), write: !caller.viewingAsBy, today })
      .catch((err) => {
        console.error('week-board loads failed (the week still answers):', errorCode(err));
        return null;
      });
    const noDataP = loadNoDataIds(supabase, [athleteId], today);
    const awayP = readAway(supabase, [athleteId]).catch(() => null);
    const draftP = canPlan ? withWeekDraft(supabase, [athleteId], weekStart) : null;
    // Monitoring (flag academy_monitoring_v1, on by default, resolved for the caller): the trainee's RPE and pain per
    // day, for the staff of this academy trainee only (monitoredTrainees: their coach, the academy manager, admin). Not
    // for the trainee's own read, and not on a club runner's board, which `mayCoach` lets a manager open. Any doubt is "off".
    const monitoringOnP = isFeatureEnabled('academy_monitoring_v1', caller.athleteId)
      .then(async on => on && caller.athleteId !== athleteId && (await monitoredTrainees(supabase, caller, [athleteId])).length > 0)
      .catch((err) => {
        console.error('week-board monitoring gate failed (off):', errorCode(err));
        return false;
      });
    // Switch `coach_runs_without_plan`: what was said of a run no workout took, for the same people as the effort and pain above. Any doubt is "off".
    const runsSaidOnP = canPlan ? isFeatureEnabled('coach_runs_without_plan', caller.athleteId)
      .then(async on => on && (await monitoredTrainees(supabase, caller, [athleteId])).length > 0)
      .catch(() => false) : false;
    // "נשלח לגרמין ב־…" (switch `watch_sent_date`), for whoever looks. Any doubt is "off".
    const sentOnP = isFeatureEnabled('watch_sent_date', caller.athleteId).catch(() => false);
    // When data last arrived, for whoever coaches them and never for the trainee's own read. Any doubt is "off".
    const lastSyncOnP = canPlan ? isFeatureEnabled('coach_trainee_last_sync', caller.athleteId).catch(() => false) : false;
    // Read ahead, side by side: what hangs on one small answer is asked as soon as that answer is here, and not after the grading, which
    // is the longest. An error is thrown where the answer is used, as before, and a read nobody came to use says nothing (`ahead`).
    const meP = ahead(Promise.resolve(supabase.from('athletes').select('id, name, academy_coach_id, academy_joined_on, group_id').eq('id', athleteId).maybeSingle()
      .then(res => (res.error && isMissingColumn(res.error)
        ? supabase.from('athletes').select('id, name, academy_coach_id, group_id').eq('id', athleteId).maybeSingle()
        : res))));
    const deliveriesP = ahead(sentOnP.then(async (on) => supabase
      .from('workout_deliveries')
      .select(sentColumns(on))
      .eq('athlete_id', athleteId)
      .gte('workout_date', weekStart)
      .lte('workout_date', weekEnd)));
    // Which plan row the week is drawn from — "on the watch" counts only ITS deliveries.
    const planRowsP = ahead(Promise.resolve(supabase
      .from('weekly_plans')
      .select('id, week_start_date, status, athlete_id, parsed_workouts')
      .eq('coach_id', COACH_ID)
      .or(planRowsFilter(athleteId))
      .eq('week_start_date', weekStart)));
    const thresholdsP = ahead(loadThresholds(supabase, [athleteId]));
    const coachP = ahead(meP.then(async ({ data }) => {
      const coachId = (data as { academy_coach_id?: string | null } | null)?.academy_coach_id;
      return coachId ? (await supabase.from('athletes').select('name, gender').eq('id', coachId).maybeSingle()).data as { name?: string; gender?: string | null } | null : null;
    }));
    const ownWeekP = ahead(meP.then(({ data }) => (academyOnlyOf(data) ? hasOwnWeek(supabase, athleteId, weekStart) : true)));
    // The same rule as the trainee's home (day-cards.ts watchDates): a delivery counts only
    // when it is of the workout the day shows — for an academy-only trainee, their own row.
    // A race that staff wrote is not the week this board draws, nor is a week that was taken back (report.ts).
    const weekPlanRowsP = ahead(Promise.all([planRowsP, meP]).then(async ([plans, { data }]) => plansForRunner(supabase, await withoutClubWeeksNotTheirs(supabase, athleteId,
      ((plans.data || []) as Array<{ id: string; week_start_date: string; athlete_id: string | null; status: string | null; parsed_workouts?: unknown }>)
        .filter(r => !isManualPlan(r) && (!academyOnlyOf(data) || r.athlete_id === athleteId))),
      athleteId, (data as { group_id?: string | null } | null)?.group_id ?? null)));
    const olderP = ahead(Promise.all([weekPlanRowsP, deliveriesP]).then(([plans, sent]) => clubOlderSent(supabase, { athleteId, planRows: plans, deliveries: (sent.data || []) as unknown as SentRow[], today })));
    const basisP = ahead(thresholdsP.then((t) => loadPlanBasis(supabase, athleteId, weekStart, t[athleteId] ?? null)));
    const threadP = ahead(readThread(athleteId));
    // An academy manager may open a club runner here (mayCoach) but not their pain, nor the words that came with it.
    // From the start of the week: nothing said about its runs is older than that.
    const seesPainP = callerMaySeePainAnswer(supabase, caller, athleteId, `${weekStart}T00:00:00+03:00`).then(Boolean, () => false);
    const groupWeekP = canPlan ? ahead(meP.then(({ data }) => groupWeekOf(supabase, athleteId, (data as { group_id?: string | null } | null)?.group_id, weekStart))) : null;
    const [report, deliveries, me, thresholds, loads, { feeds, unread: feedUnread, lastSync }, test, planRows, ownNow, outside] = await Promise.all([
      computeAcademyWeekAdherence({ weekStart, onlyAthleteId: athleteId, keepDetail: true, showSecond: true }),
      deliveriesP,
      meP,
      thresholdsP,
      loadsP,
      readAthleteFeeds(supabase, athleteId),
      loadTestState(supabase, athleteId, today),
      planRowsP,
      // For whoever may write over it. Not read is an error: '' would say that there is nothing to lose.
      canPlan ? loadTraineeWeeks(supabase, [athleteId], weekStart, { orThrow: true, skipTakenBack: true }) : null,
      // It never throws: not read = nobody, and the words are as before.
      planOutsideFrom(supabase, [athleteId]),
    ]);
    // Not read is not "not on the watch", and not "the club's week is theirs". What is not there yet is none.
    for (const { error } of [deliveries, me, planRows]) if (error && !isSchemaMissing(error)) throw error;
    // What excuses a session from "לא בוצע": a day before joining, an optional session,
    // a day after the watch stopped sending (data-feed.ts), every day when nothing was ever connected.
    const joinedOn = ((me.data as { academy_joined_on?: string | null } | null)?.academy_joined_on ?? null)?.slice(0, 10) ?? null;
    const feedLostOn = (await noDataP).has(athleteId) ? NEVER_CAME : feedBroken(feeds.run) && feeds.run.days != null ? shiftDate(today, -feeds.run.days) : null;
    const thresholdSec = thresholds[athleteId] ?? null;

    const coach = await coachP;
    const coachName = coach?.name ?? null;
    const coachGender = coach?.gender ?? null;

    const graded = report.athletes[0]?.week.workouts ?? [];
    // An academy-only trainee (no club group) never gets the CLUB week as theirs: until
    // their coach writes their own, the week is empty and says so (academy-dash.html).
    const ownWeek = await ownWeekP;
    const rows = ownWeek ? graded : [];
    // The other workouts of its days (same-day.ts): under the row of their date, never rows of their own.
    const others = ownWeek ? report.athletes[0]?.week.sameDay ?? [] : [];
    const weekPlanRows = await weekPlanRowsP;
    const sent = (deliveries.data || []) as unknown as SentRow[];
    const sentTimes: SentTimes | undefined = (await sentOnP) ? { days: new Map(), keys: new Map() } : undefined;
    const older = await olderP;
    const onWatch = watchDates({
      dates: Array.from({ length: 7 }, (_, i) => addDaysToDateStr(weekStart, i)),
      athleteId,
      planRows: weekPlanRows,
      deliveries: sent,
      weekStartOf: planWeekStartOf,
      today,
      older,
      sent: sentTimes,
    });
    const sentKeys = watchKeys({ athleteId, planRows: weekPlanRows, deliveries: sent, today, older, sent: sentTimes });
    // The report may still grade a trainee with no week of their own by the club's (club-week-from.ts). None of its rows is
    // drawn here, so a run one of them took is a run beside the plan, as every other. By its id: once, whoever took it.
    const unclaimedRuns = report.athletes[0]?.week.unmatched ?? [];
    const unmatchedRuns = ownWeek ? unclaimedRuns
      : [...new Map([...unclaimedRuns, ...graded.flatMap(r => (r.actual ? [r.actual] : []))].map(a => [String(a.id), a])).values()];
    // The footer marks need only the matched runs, so they are read while the steps' lane
    // is resolved below rather than after it.
    const runsSaid = await runsSaidOnP;
    const marksP = loadBoardMarks(supabase, {
      athleteId, weekStart, weekEnd, thread: threadP,
      activityIds: [...[...rows, ...others].filter(r => r.completed && r.actual?.id).map(r => String(r.actual!.id)),
        ...(runsSaid ? unmatchedRuns.map(a => String(a.id)) : [])],
    }).catch((err) => {
      console.error('week-board marks failed (the week still answers):', errorCode(err));
      return null;
    });
    const monitoringP = monitoringOnP.then(on => (on
      ? loadWeekMonitoring(supabase, {
        athleteId, weekStart, weekEnd,
        activityIds: [
          ...rows.filter(r => r.completed && r.actual?.id).map(r => String(r.actual!.id)),
          ...unmatchedRuns.map(a => String(a.id)),
        ],
      }).catch((err) => {
        console.error('week-board monitoring failed (the week still answers):', errorCode(err));
        return 'missing' as const;
      })
      : null));

    // FX-1: a done strength row carries the logged session that closed it (the trainee home's rule,
    // lib/academy/strength-rows-server.ts), gated on the caller's strength_training flag. Read beside the
    // marks; no strength row = no read. Never fails the week (the helper reads an error as "none").
    const strengthP = weekStrength(supabase, athleteId, weekStart, rows, others, caller.athleteId);

    // Whose paces the steps are in. A trainee with no plan of their own this week is graded
    // against the CLUB's week (report.ts: individual plan, else the shared one), so those
    // steps carry a squad's lane paces — lane 1's on a unified plan, which is what
    // `extractWorkouts` hands back for it. Restated against that lane's reference and drawn
    // at the trainee's own threshold, they read as the session at THEIR pace, which is
    // exactly what screen 1 offers to send; drawn as stored, an academy beginner would see
    // a sub-2:30 squad's 3:05 reps as their plan.
    const basis = rows.length > 0 ? await basisP : null;
    const fromClub = !!basis?.fromClub;
    // Nobody knows whose paces the club's week is in: the sessions are drawn without them.
    const noPackPace = !!basis?.packsUnclear;
    const shown = noPackPace ? rows.map(rowWithoutPackPaces) : rows;
    const paced = !!thresholdSec && !noPackPace;
    const referenceSec = basis?.referenceSec ?? thresholdSec ?? DISPLAY_REFERENCE;
    // A planned pace in the steps' own terms → the trainee's.
    const scale = basis?.scale ?? 1;
    const toTrainee = (sec: number | null) => (sec && scale !== 1 ? Math.round(sec * scale) : sec);
    // The same factor restates the steps the ⚡ is priced over: a club week priced as stored
    // would be the lane's session against the trainee's threshold.

    // ⚡: the stored load of each run, and the plan priced at the threshold valid TODAY,
    // over the same steps and estimate options /api/academy/load's planned week uses.
    const loadOf = new Map((loads?.rows ?? []).map(r => [r.activityId, r.load]));
    const loadT = loads ? thresholdOn(today, loads.tests)?.thresholdSec ?? null : null;
    const parsed = shown.map(r => r.detail?.workout).filter(Boolean) as ParsedWorkout[];
    const estimate = restateOptions(planEstimateOptions(parsed), scale);
    const [marks, strength, monitoringRead, seesPain] = await Promise.all([marksP, strengthP, monitoringP, seesPainP]);
    const monitoring = monitoringRead === 'missing' ? null : monitoringRead;
    const commentOf = (id: string) => {
      const m = marks?.byActivity.get(id);
      return m?.commentWithPain && !seesPain ? null : m?.comment;
    };
    const awayRows = await awayP;
    // An academy manager may open a club runner here: of a break they see the days, and not what kind.
    const away = (await awayById(supabase, awayRows ?? [], today, caller.athleteId, () => seesPain)).get(athleteId);
    /** Each row's planned ⚡ unrounded, for the week's sum. */
    const planRaw: number[] = [];
    const planRawOthers: number[] = [];

    // `read`: the row as it was graded; `row`: as it is drawn, without a pack's paces where nobody knows whose they are.
    const toBoard = (row: WorkoutAdherenceRow, read: WorkoutAdherenceRow, other?: true): WeekBoardWorkout => {
      const steps = row.detail?.workout.steps ?? [];
      // Named from the structure, the way the book names it (`6 × 800 מ׳`) — the club's own
      // titles are day names (`שלישי`), which the row already says.
      const model = steps.length ? fromLibrarySteps(absoluteToLibrary(steps, referenceSec).steps) : null;
      // Sized as the home card sizes it (day-cards → todayCard): the same steps, reference
      // and threshold, so the row, the card and screen 4 print one number.
      const optional = !!row.detail?.workout.optional;
      const judged = boardRow(row, today, sessionSize(steps, referenceSec, basis?.drawAtSec ?? referenceSec), { optional, joinedOn, feedLostOn });
      // The day's run may have been both workouts: grey, not "not done".
      const graded = row.notJudged ? { ...judged, compliance: { color: 'grey' as const, caret: null, ratio: null, measure: null } } : judged;
      const { plannedM } = graded;
      const clubRow = other ? null : clubRowOnWatch({ athleteId, planRows: weekPlanRows, date: row.date, rowKey: row.planned.workoutKey, keys: sentKeys, sent: sentTimes });
      const activityId = row.actual?.id ? String(row.actual.id) : null;
      const logged = strengthRowFields(row, other ? strength.of(row) : strength.byDate);
      const runLoad = row.completed && activityId ? loadOf.get(activityId) : undefined;
      const planLoad = loadT && !noPackPace && steps.length ? plannedLoad(restateSteps(steps, scale), loadT, estimate) : 0;
      // Neither an optional session nor a day before joining is planned load.
      (other ? planRawOthers : planRaw).push(optional || row.notJudged || (other && !tellsWorkoutsApart(row.date)) || graded.excuse === 'beforeJoin' ? 0 : planLoad);
      const plannedPace = row.pace.plannedMin && row.pace.plannedMax
        ? Math.round((row.pace.plannedMin + row.pace.plannedMax) / 2)
        : null;
      const { plannedMin: paceMin, plannedMax: paceMax } = row.pace;
      return {
        date: row.date,
        dayOfWeek: new Date(`${row.date}T12:00:00Z`).getUTCDay(),
        name: model ? structureName(model) : row.name,
        compliance: graded.compliance,
        plannedM,
        actualM: graded.actualM,
        // Without a test of their own, the planned minutes and pace would be a lane's (the
        // home card withholds them too): the distance stands, the rest waits for a test.
        plannedSec: paced ? graded.plannedSec : null,
        actualSec: graded.actualSec,
        ...plannedRangeFields(row, { withTime: paced }), // the time's two ends wait with plannedSec
        plannedPace: paced ? toTrainee(plannedPace) : null,
        // The two ends, in the same terms as the middle: a pace inside them is not off the plan.
        ...(paced && paceMin && paceMax && paceMin < paceMax && oneWorkPace(steps)
          ? { plannedPaceMin: toTrainee(paceMin), plannedPaceMax: toTrainee(paceMax) } : {}),
        // The work's pace where the reps were read; the whole run's only when the session
        // was graded against a whole-session band — never a run average set beside a rep
        // target, which would call every interval session slow.
        actualPace: workPaceOfRow(read) ?? (read.pace.comparedMin != null && read.pace.comparedMin === read.pace.plannedMin ? row.pace.actual : null),
        // Each of the day's workouts by its own delivery: a correction of one leaves the other on the watch.
        onWatch: other ? sentKeys.has(`${row.date}|${row.planned.workoutKey}`) : clubRow?.onWatch ?? onWatch.has(row.date),
        ...sentField(other ? sentTimes?.keys.get(`${row.date}|${row.planned.workoutKey}`) : clubRow ? clubRow.at : sentTimes?.days.get(row.date)),
        steps,
        note: row.detail?.workout.description ?? null,
        activityId,
        load: runLoad != null ? Math.round(runLoad) : null,
        plannedLoad: planLoad > 0 ? Math.round(planLoad) : null,
        // Only what a coach or the trainee wrote (or a record) is a mark; computed for
        // every row so the coach's screen can draw them too.
        marks: marks ? rowMarks(marks, row.date, row.completed ? activityId : null) : {},
        offLine: offLineOf(graded),
        comment: (row.completed && activityId ? commentOf(activityId) : null) ?? null,
        // The effort the session asks for (RPE band from the book's kind) — doc p.3 "RPE בפועל מול המיועד".
        plannedRpe: model ? plannedRpeFor(guessKind(model, row.name)) : null,
        ...(optional ? { optional: true } : {}),
        ...(graded.excuse ? { excuse: graded.excuse } : {}),
        ...logged,
        // A logged strength session answers for its workout: it was done, whatever no run can say.
        ...(other ? { workoutKey: row.planned.workoutKey } : {}),
        ...(row.notJudged && !logged.strengthActivityId ? { notJudged: true as const } : {}),
        // Absent unless the monitoring flag is on for the caller (older clients read no new key).
        ...(monitoring && !other ? monitoring.forDay(row.date, row.completed && activityId ? [activityId] : [],
          others.flatMap(o => (o.date === row.date && o.actual?.id ? [String(o.actual.id)] : []))) : {}),
        // The day's other workout: only with a report of its own, beside the first one's.
        ...(monitoring && other && activityId ? monitoring.forOther(row.date, [activityId]) : {}),
      };
    };
    const workouts = shown.map((row, i) => {
      const sameDay = others.filter(o => o.date === row.date).map(o => toBoard(o, o, true));
      return { ...toBoard(row, rows[i]), ...(sameDay.length ? { sameDay } : {}) };
    });
    const second = workouts.flatMap(w => w.sameDay ?? []);
    const counted = second.filter(w => tellsWorkoutsApart(w.date));

    // The week's runs no session claimed — a run on a rest day, the second run of a day:
    // their own rows ("ריצה לא מתוכננת"), in the done km, time and ⚡ (issue 25).
    const saidOfRun = (id: string) => {
      const feel = marks?.byActivity.get(id)?.feel;
      const comment = commentOf(id);
      const { rpe, pain } = monitoring?.forRun(id) ?? {};
      return { ...(feel != null ? { feel } : {}), ...(comment ? { comment } : {}), ...(rpe ? { rpe } : {}), ...(pain ? { pain } : {}) };
    };
    const unplanned = unmatchedRuns.map(a => ({
      activityId: String(a.id),
      date: a.date,
      distanceM: a.distance || null,
      durationSec: (a.movingDuration ?? a.duration) || null,
      load: loadOf.get(String(a.id)) != null ? Math.round(loadOf.get(String(a.id)) as number) : null,
      ...(second.some(w => w.activityId === String(a.id)) ? { sameDay: true as const } : runsSaid ? saidOfRun(String(a.id)) : {}),
    })).sort((x, y) => x.date.localeCompare(y.date));

    // The week's ⚡: planned = the plan's non-optional sessions summed unrounded and then
    // rounded, exactly as /api/academy/load sums this week's dashed frame, so the tile and
    // the bar print one number. Done = what the matched runs stored.
    const sumOf = (list: number[]) => list.reduce((a, b) => a + b, 0);
    const plannedLoadSum = sumOf(planRaw);
    // Done = EVERY priced run of the week, planned or not — exactly what the month view's
    // weekly bar sums (load-payload `weekly`), so the tile and the bar print one number.
    const weekEndSoFar = weekEnd < today ? weekEnd : today;
    const doneLoadSum = (loads?.rows ?? [])
      .filter(r => r.date >= weekStart && r.date <= weekEndSoFar && r.load != null)
      .reduce((a, r) => a + (r.load ?? 0), 0);

    const inTotals = (w: WeekBoardWorkout) => ({
      completed: w.compliance.color !== 'red' && w.compliance.color !== 'grey',
      plannedM: w.plannedM,
      actualM: w.actualM,
      plannedSec: w.plannedSec,
      actualSec: w.actualSec,
      notPlanned: w.excuse === 'optional' || w.excuse === 'beforeJoin' || !!w.notJudged,
    });
    const unclaimed = (u: { distanceM: number | null; durationSec: number | null }) => (
      { completed: true, plannedM: null, actualM: u.distanceM, plannedSec: null, actualSec: u.durationSec, notPlanned: true });

    const drafts = await draftP;
    const body: WeekBoard = {
      weekStart,
      weekEnd,
      today,
      athlete: { id: athleteId, name: (me.data as { name?: string } | null)?.name ?? report.athletes[0]?.name ?? '' },
      ...away,
      ...(awayRows ? {} : { availabilityUnread: true as const }),
      coachName,
      coachGender,
      thresholdSec,
      referenceSec,
      fromClub,
      totals: {
        ...weekTotals([
          ...workouts.map(inTotals),
          ...unplanned.map(unclaimed),
        ]),
        ...plannedKmEnds(workouts.filter(w => w.excuse !== 'optional' && w.excuse !== 'beforeJoin')),
        plannedLoad: loadT && plannedLoadSum > 0 ? Math.round(plannedLoadSum) : null,
        doneLoad: loads ? Math.round(doneLoadSum) : null,
        ...(counted.length ? {
          all: {
            // A second strength workout is in neither count, logged or not: the lists that read no strength log say the same.
            ...weekTotals([...workouts.map(inTotals), ...counted.map(w => ({ ...inTotals(w), notPlanned: inTotals(w).notPlanned || !!w.strengthActivityId }))].concat(unplanned.filter(u => !counted.some(w => w.activityId === u.activityId)).map(unclaimed) as never)),
            plannedLoad: loadT && plannedLoadSum + sumOf(planRawOthers) > 0 ? Math.round(plannedLoadSum + sumOf(planRawOthers)) : null,
          },
        } : {}),
      },
      workouts,
      restDays: restDaysOf(weekStart, workouts.map(w => w.date)).map(d => (monitoring
        // A rest day's RPE / pain: its self-report, a pain report, or a run no session claimed.
        ? { ...d, ...monitoring.forDay(d.date, unplanned.filter(u => u.date === d.date).map(u => u.activityId)) }
        : d)),
      unplanned,
      // The ⚡ tile only on numbers that mean something: not on a broken feed, not while
      // runs are still being priced.
      loadOk: !!loads && loadStatus(loads.rows, today, { feed: feeds.run, pending: loads.pending }).kind === 'ok',
      test,
      canWatch: feeds.canWatch,
      ...(outside.has(athleteId) ? { monitorOnly: true as const } : {}),
      feedGap: feedBroken(feeds.run) && (feedLostOn == null || weekEnd >= feedLostOn) ? feeds.run : null,
      ...((await lastSyncOnP) && !feedUnread ? { lastSync } : {}),
      joinedOn,
      // The coach plans from this screen; the trainee only reads it.
      canPlan,
      ...(ownNow ? { weekVersion: weekVersionOf(ownNow[athleteId]?.workouts ?? []) } : {}),
      ...(drafts ? { weekDraft: drafts.has(athleteId) } : {}),
      ...(monitoringRead === 'missing' || monitoring?.missing ? { monitoringMissing: true as const } : {}),
      ...(!marks || marks.unread ? { marksMissing: true as const } : {}),
      ...(!marks || marks.otherUnread ? { otherMarksMissing: true as const, otherMarksParts: marks?.otherUnreadParts ?? ['reviews' as const, 'records' as const] } : {}),
      ...(groupWeekP ? await groupWeekP : {}),
    };
    return NextResponse.json({ ...body, ...PAST_DAYS_STAY });
  } catch (error) {
    console.error('week-board error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the week' }, { status: 500 });
  }
}

/** A read that is started before it is known to be needed: its error waits for whoever awaits it, and is nobody's when nobody does. */
function ahead<T>(read: Promise<T>): Promise<T> {
  read.catch(() => {});
  return read;
}

/**
 * Only a READ group_id of null says so: the fallback read (no migration columns) has no
 * group_id at all, and an unknown group must not take a club member's week away.
 */
const academyOnlyOf = (me: unknown): boolean => !!me && 'group_id' in (me as object) && (me as { group_id?: string | null }).group_id === null;

/** Did their coach plan this week for them? A race that staff wrote is not such a week. */
async function hasOwnWeek(supabase: ReturnType<typeof createServerClient>, athleteId: string, weekStart: string): Promise<boolean> {
  const { data, error } = await supabase.from('weekly_plans').select('id, manual:parsed_workouts->manual').eq('athlete_id', athleteId).eq('week_start_date', weekStart);
  if (error) throw error;
  return ((data || []) as Array<{ manual?: unknown }>).some((r) => r.manual !== true);
}

/**
 * The club's week beside the trainee's own, only for somebody who trains by it. An academy trainee with no pack, or a youth, has
 * none (noClubWeekIds: the rule of their own week and of the watch). With no pack the answer says so, `groupWeekNotTheirs`; of a youth
 * in a pack nothing is said. The academy's levels have no week of their own to show instead. Not known whose it is: no days, nothing said.
 */
async function groupWeekOf(supabase: ReturnType<typeof createServerClient>, athleteId: string, groupId: string | null | undefined, weekStart: string): Promise<Pick<WeekBoard, 'groupDays' | 'groupWeekNotTheirs' | 'clubWeekCopy' | 'clubWeek'>> {
  try {
    if ((await noClubWeekIds(supabase, [athleteId])).has(athleteId)) return { groupDays: [], ...(groupId ? {} : { groupWeekNotTheirs: true as const, ...(await clubWeekFor(supabase, athleteId, weekStart)) }) };
  } catch (err) {
    console.error('week-board: whose the group week is was not read:', errorCode(err));
    return { groupDays: [] };
  }
  return { groupDays: await groupDaysOf(supabase, groupId, weekStart) };
}

/** The club's published week, for a trainee with no pack: whether it may be copied to them, and what would be. Not read: it may not. */
async function clubWeekFor(supabase: ReturnType<typeof createServerClient>, athleteId: string, weekStart: string): Promise<Pick<WeekBoard, 'clubWeekCopy' | 'clubWeek'>> {
  try {
    if (!(await clubWeekOffered(supabase, athleteId))) return { clubWeekCopy: false };
    const published = (await publishedClubWeek(supabase, weekStart))?.parsed;
    const days = published ? await daysOfClub(supabase, published, null, weekStart) : [];
    return { clubWeekCopy: true, clubWeek: published && days.length ? { version: clubVersionOf(published), days } : null };
  } catch (err) {
    console.error('week-board: the club week to copy was not read:', errorCode(err));
    return { clubWeekCopy: false };
  }
}

/**
 * The group's session of each day this week, in the version of the trainee's pack (none: the middle one), read by the
 * paces that version was written for. It is the version "the whole week from the club" copies. By goal band it was
 * another pack's, with its paces read as if they were the trainee's own;
 * named the way the book names a structure; the club's own description when it has one.
 * Never throws: a missing club week is an empty list.
 */
async function groupDaysOf(supabase: ReturnType<typeof createServerClient>, groupId: string | null | undefined, weekStart: string): Promise<Array<{ date: string; name: string }>> {
  try {
    const club = await loadClubWeek(supabase, weekStart);
    return club ? await daysOfClub(supabase, club, groupId, weekStart) : [];
  } catch (err) {
    console.error('week-board group days failed:', errorCode(err));
    return [];
  }
}

async function daysOfClub(supabase: ReturnType<typeof createServerClient>, club: unknown, groupId: string | null | undefined, weekStart: string): Promise<Array<{ date: string; name: string }>> {
  const packs = await loadShownPacks(supabase);
  const lane = packs.versionOf(groupId);
  const { referenceSec, packsUnclear } = planPaceBasis({ planAthleteId: null, parsedWorkouts: club, lane, laneRefs: packs.refs, thresholdSec: null });
  const byDay = new Map<number, string[]>();
  for (const stored of forNoTest(club, extractWorkouts(club, lane), lane, null)) {
    const w = packsUnclear && stored ? workoutWithoutPackPaces(stored) : stored;
    if (typeof w?.dayOfWeek !== 'number' || !Array.isArray(w.steps) || !w.steps.length) continue;
    const model = fromLibrarySteps(absoluteToLibrary(w.steps, referenceSec).steps);
    const said = (w.description || '').trim();
    const name = said && said.length <= 60 ? said : model ? structureName(model) : w.name;
    byDay.set(w.dayOfWeek, [...(byDay.get(w.dayOfWeek) ?? []), name]);
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([d, names]) => ({ date: addDaysToDateStr(weekStart, d), name: names.join(' · ') }));
}
