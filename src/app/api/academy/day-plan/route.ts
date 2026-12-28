import { isDeepStrictEqual } from 'node:util';
import { NextResponse } from 'next/server';
import { setIndividualPlanStatus, traineeRowOf, writeIndividualWeek } from '@/lib/plan-builder/server';
import { getStreamServerClient } from '@/lib/stream/server';
import { postAcademyDayWorkout } from '@/lib/academy/thread-server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { watchMessageHeld } from '@/lib/notifications/send-approval';
import { askForMany, type Handed } from '@/lib/watch/group-message';
import { requireTraineeAccess, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import { PACE_GROUPS_UNCLEAR_ANSWER, PaceGroupsUnclearError } from '@/lib/plans/pace-group';
import { laneForBand, lanesDiffer, type Lane } from '@/lib/academy/group-lane';
import { fromClubPaces, pickSeniorDay, seniorFromWorkout } from '@/lib/academy/senior-pick';
import {
  allAcademyTraineeIds, loadClubWeek, loadPackReferences, loadThresholdSources, loadTrainees, loadTraineeWeeks,
  loadSeniorSeed,
} from '@/lib/academy/book-server';
import {
  MOST_ON_A_DAY, addToDay, countOn, decideRecipients, hasWorkoutOn, mergeDay, resolveThreshold, sendCandidates, withBandNote, type PaceBasis, type SkipReason,
} from '@/lib/academy/day-send';
import {
  hasAbsolutePaces, resolveLibraryWorkout, type LibraryStep,
} from '@/lib/academy/library';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import { sameVersions, versionsOf, withoutMarks } from '@/lib/plan-builder/week-version';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { applyPaceAdjust, wordsForAnother } from '@/lib/academy/coach-tools';
import { pacedForSec, withPacedFor } from '@/lib/academy/paced-for';
import { clubFitOn } from '@/lib/academy/club-fit-server';
import { loadPaceAdjusts } from '@/lib/academy/coach-tools-server';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { SEND_RUNNING_MESSAGE } from '@/lib/watch/send-lock';
import { NOTHING_LEFT_TO_SEND } from '@/lib/plans/pack-copies';
import { ranUnclearText, stayedAnswer } from '@/lib/watch/old-stays';
import { lastPartOnRecord } from '@/lib/watch/ran';
import { KEPT_BY_RACE, RACE_KEEPS_DAY, RACE_KEEPS_DAY_MESSAGE } from '@/lib/watch/send-words';
import { pushWeekToAthlete } from '@/lib/garmin/push-week';
import type { PreviewCopy } from '@/lib/watch/send-preview';
import { ownDayPreview, previewOn } from '@/lib/watch/send-preview-server';
import { sentPlanStatus } from '@/lib/plans/plan-status';
import { academyDayAsk, notifyPlanSaved, planSavedMessage } from '@/lib/academy/loop-notify';
import { alertAcademyWatchFailed } from '@/lib/academy/watch-failed-alert';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { isCalendarDate } from '@/lib/calendar-date';
import { isFeatureEnabled } from '@/lib/features/server';
import { raceOn } from '@/lib/plans/personal-week';
import { validateWorkoutSteps } from '@/lib/day-session/workout';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
// A handful of trainees, one workout each: two Garmin calls and a read-back per trainee.
export const maxDuration = 120;
/** After this nobody new is started: the one being sent can still finish, and the answer goes out before the limit above. */
const STOP_AFTER_MS = 80_000;

/**
 * One trainee's day — the workout book v3's "לבחור → להתאים → לשלוח".
 *
 *   GET  /api/academy/day-plan?athleteId=…&date=YYYY-MM-DD[&lane=1|2|3]
 *        → the trainee (band, lane, threshold), the senior groups' session that day and
 *          their other sessions that week (both relative, see senior-pick.ts), what the
 *          trainee already has that day, and the coach's other trainees for "send to
 *          others too". 500 when one of those was not read: an empty day is a day with nothing on it.
 *          The trainee and each of the others has `race`: { name } when staff wrote a race for them on that day, else
 *          null. `raceUnknown: true` beside a null = a week written by hand does not say whose workout that day's is.
 *
 *   POST /api/academy/day-plan
 *        { date, recipients: [primary, …others], workout: { name, notes, steps }, entryId?, expected?, expectedVersions? }
 *        → each recipient's own copy, resolved from THEIR threshold, saved into their week
 *          and pushed to their watch through `pushWeekToAthlete` — the same delivery the
 *          planner and "לשלוח שוב" use. ("לשמור בספר" is the book's own POST, which already
 *          guards what an entry may hold.)
 *          `expected` = the names of what the app believes is on the PRIMARY's day, as GET's
 *          `existing` gave them ([] = free, '' = a workout with no name). The primary's day is
 *          the only one a send replaces: if it holds something else, 409 { code: 'day-changed',
 *          athleteId, existing: names } and nothing is written or sent. Without it: no check.
 *          GET says `checksExpected: true` where this check exists.
 *          `expectedVersions` = the same day as GET's `existingVersions` gave it (one string for each workout of
 *          `existing`): a workout with the same name and other steps, note or km is something else too. Same 409,
 *          which then has `existingVersions` as they are now. Without it: names only, as before.
 *
 * Gated per trainee by `requireTraineeAccess` (the manager, or that trainee's own coach),
 * which is narrower than push-workouts' any-staff: this route takes steps in the body, and
 * the only people who may put a session on a trainee's watch are the ones coaching them.
 *
 * The steps arrive RELATIVE (`hasAbsolutePaces` refuses anything else) and are resolved
 * here, per recipient. A pace computed on the phone for the first trainee is never what a
 * second trainee receives — the defect plan-slot.ts exists to prevent.
 *
 * `workout.paceLane` (1-3): the steps are in that pack's paces (a library or a club workout). They are made
 * relative here, as the GET does with the club's week, and then go on like all the others. The GET says
 * `takesClubPaces` so the app knows to send them.
 *
 * One send plans at most 30 people. Whoever is past that is in `results` as failed, reason `too-many`: nothing was
 * saved or sent for them, and the same request with them alone sends it. Whoever there was no time left for is there
 * too, as failed, reason `no-time-left`, with the same meaning.
 *
 * `notifyAthletes: false` (the week's send has the same field) is a quiet send: saved and on the watch as always, but the
 * trainee gets no notice of it and no new line in the thread; a line this day already has is brought up to date.
 * True, or no field: they are told, as before. GET says `takesQuiet: true` where this is read.
 *
 * While `send_approval_gate` is on, a send to more than one trainee tells nobody by itself: the plans are saved and the watches get the
 * workout at once, and the messages wait for the owner's yes, all of them as one question. On a result: `messageWaits: true` = theirs
 * waits; `messageLost: true` = it could not be put to the owner and is not sent. To one trainee: told at once, unless `partOfMany: true` says
 * that this is a part of a send to more; parts that come within seconds of each other are one question. GET says
 * `messageApproval`: 'needed', or 'unread' when the switch was not read (promise no message); not there = the switch is off.
 *
 * `workout.important` (true/false): the coach's mark, whoever ran it is asked how it was (lib/plans/marked-workout.ts). Without it
 * the same workout keeps the mark it has. GET says `takesImportant: true` where this is read.
 *
 * A send replaces the WHOLE day of the plan, also when it had two workouts. `replaced` on a result names what was there, and
 * the trial has `replaces: [{ athleteId, names }]` for whom it would be so.
 *
 * `mode: "add"` (`watch_second_workout`, asked for the coach): the workout goes beside the one the first recipient's day has, and
 * nothing is replaced. 409 with nothing saved or sent, for the trial too: `add-off` = the switch is off, `day-full` = the day has two. And `day-changed`, as
 * for a replace by `expected` / `expectedVersions`, and also when another save of the day came between this one's read and its write.
 * No `mode` = the whole day is replaced. GET says `takesAdd: true` when the day has exactly one workout and an add would be taken.
 *
 * `dryRun: true` stops before the first write: `{ dryRun, workout: { name, notes, steps, review } }`, the workout as
 * it would go. Packs that are not clear, or a week that can't be read, refuse it as they refuse the send. `expected`
 * is the send's own check. `tooMany: [{ athleteId, name }]` is there when the send would leave people out. The send's own answer repeats the name and the note in `workout`.
 * `watchPreview: true` with it, and `watch_send_preview` on: also `watch: { copies }`, what each trainee's Garmin would get (POST /api/watch/preview).
 */


function dayOfWeekOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

const namesOf = (list: Array<string | null | undefined>) => list.map(n => (n ?? '').trim());
const onDay = (workouts: ParsedWorkout[] | undefined, dayOfWeek: number) => (workouts ?? []).filter(w => w.dayOfWeek === dayOfWeek);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const sameNames = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

const DAY_WORD = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

/** One send plans at most this many people; the rest are named in the answer as not sent to. */
const MOST_PER_SEND = 30;
/** More than this is no list of trainees: refused before anybody is looked up. */
const MOST_ASKED = 300;

/** May this coach put a second workout on a day? Not read = no. */
const addsOn = async (athleteId: string | null | undefined, db: ReturnType<typeof createServerClient>): Promise<boolean> => {
  if (!athleteId) return false;
  try { return (await isFeatureEnabled('watch_second_workout', athleteId, db)) === true; } catch { return false; }
};

const packsUnclear = () => NextResponse.json(PACE_GROUPS_UNCLEAR_ANSWER, { status: 400 });

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const athleteId = (url.searchParams.get('athleteId') || '').trim();
    const date = url.searchParams.get('date') || '';
    if (!athleteId || !isCalendarDate(date)) {
      return NextResponse.json({ error: 'athleteId and date=YYYY-MM-DD are required' }, { status: 400 });
    }
    const { denied, caller, pair } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const weekStart = planWeekStartOf(date);
    const dayOfWeek = dayOfWeekOf(date);

    const visible = await visibleTraineeIds(caller, request, { orThrow: true });
    const rosterIds = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
    const ids = [...new Set([athleteId, ...rosterIds])];

    const [trainees, thresholds, weeks, club, refs, adjusts] = await Promise.all([
      // A read that failed is an error, never an empty day: the app reads this again before a send, to see what changed.
      loadTrainees(supabase, ids, { orThrow: true }),
      loadThresholdSources(supabase, ids, { orThrow: true }),
      // A week the coach took back is no plan: its stored workouts neither fill a day nor come back with one (B-04).
      loadTraineeWeeks(supabase, ids, weekStart, { orThrow: true, skipTakenBack: true, withByHand: true }),
      loadClubWeek(supabase, weekStart, { orThrow: true }),
      // Null, packs that are not clear or could not be read: the club's session is shown without paces.
      loadPackReferences(supabase).catch((e) => { console.error('day-plan packs:', errorCode(e)); return null; }),
      // The coach's pace update in force that week (coach tools, migration 141): every pace
      // the screens draw and every pace sent goes through it. `{}` = none = as before.
      loadPaceAdjusts(supabase, ids, weekStart, { orThrow: true }).catch((e) => { console.error('day-plan pace adjusts:', errorCode(e)); return null; }),
    ]);

    const me = trainees.find(t => t.id === athleteId);
    const bandLane = laneForBand(me?.bandNumber);
    const asked = Number(url.searchParams.get('lane'));
    const lane: Lane = asked === 1 || asked === 2 || asked === 3 ? asked : bandLane ?? 2;
    const senior = pickSeniorDay(club, lane, dayOfWeek, refs?.[lane] ?? null);
    const myWeek = weeks[athleteId] ?? { planId: null, workouts: [] };
    const mine = resolveThreshold(thresholds[athleteId]?.sec, me?.bandThresholdSec, thresholds[athleteId]?.source);

    const others = trainees
      .filter(t => t.id !== athleteId && t.isAcademy && t.active)
      .map(t => ({
        id: t.id,
        name: t.name,
        // No test: their band's own pace, when it has one (day-send.ts).
        ...(() => {
          const r = resolveThreshold(thresholds[t.id]?.sec, t.bandThresholdSec, thresholds[t.id]?.source);
          return { thresholdSec: r.sec, paceBasis: r.basis };
        })(),
        paceAdjust: adjusts?.[t.id] ?? {},
        hasGarmin: t.hasGarmin,
        lane: laneForBand(t.bandNumber),
        busy: hasWorkoutOn(weeks[t.id]?.workouts ?? [], dayOfWeek),
        ...raceOn(weeks[t.id]?.byHand ?? [], dayOfWeek, club),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    // Of the week as it is stored: a day with no week of theirs yet is the club's, which `existing` does not show.
    const race = raceOn(myWeek.byHand ?? [], dayOfWeek, club);
    const takesAdd = !!myWeek.planId && countOn(myWeek.workouts, dayOfWeek) === 1 && !race.race && !('raceUnknown' in race && race.raceUnknown)
      && await addsOn(caller.athleteId, supabase);

    const fitsClub = await clubFitOn(supabase, caller.athleteId);

    return NextResponse.json({
      date,
      weekStart,
      dayOfWeek,
      trainee: {
        id: athleteId,
        name: me?.name ?? pair?.name ?? '',
        bandNumber: me?.bandNumber ?? null,
        lane,
        bandLane,
        thresholdSec: mine.sec,
        // 'band' = no test yet, priced from the band; 'coach' = the coach's baseline. The screens say so.
        paceBasis: mine.basis,
        paceAdjust: adjusts?.[athleteId] ?? {},
        hasGarmin: !!me?.hasGarmin,
        ...raceOn(myWeek.byHand ?? [], dayOfWeek, club),
      },
      lanesDiffer: club ? lanesDiffer(club) : false,
      hasClubWeek: !!club,
      takesClubPaces: true,
      // `book_club_to_trainee`: POST day-plan/club-fit shows one club workout in this trainee's paces. Not there = the switch is off.
      ...(fitsClub ? { fitsClubToTrainee: true } : {}),
      takesQuiet: true,
      takesImportant: true,
      ...(await messageApproval(false)),
      ...(takesAdd ? { takesAdd: true } : {}),
      // The packs' goals don't say who is pack 1, 2 or 3 (or were not read): `senior` has no paces, and a paceLane is refused.
      ...(refs ? {} : { packsUnclear: true }),
      // Every `paceAdjust` here is {} because it was not read, not because there is none. A send reads it again, or stops.
      ...(adjusts ? {} : { paceAdjustUnread: true }),
      senior,
      existing: onDay(myWeek.workouts, dayOfWeek),
      // Which workouts these are, to send back as `expectedVersions`. A server without this field checks names only.
      existingVersions: versionsOf(onDay(myWeek.workouts, dayOfWeek)),
      // POST's `expected` is checked here. A server that doesn't say so ignores the field and sends.
      checksExpected: true,
      // The day already in their plan, as an editable draft (Ofer, 2026-10-19: "editing too,
      // not only auto-detection"): the coach re-opens a SENT day, fixes it and sends again —
      // the send replaces it on the watch (push-week replaces by plan and date) and edits the
      // thread's day card in place. Its paces are the trainee's own, so it is restated against
      // their own threshold. The name and the note are the coach's, without this trainee's paces: the day can be sent to more, and the steps say the pace.
      existingEdit: (() => {
        const w = myWeek.workouts.find(x => x.dayOfWeek === dayOfWeek);
        if (!w || !mine.sec) return null;
        // Without their pace update: the screens and the send add it, and to somebody else theirs.
        const plain = applyPaceAdjust(w as ParsedWorkout, mine.sec, {});
        const draft = seniorFromWorkout(plain, pacedForSec(plain) ?? mine.sec);
        const { name, note } = wordsForAnother({ name: w.name || draft.name, description: w.description }, [w.steps ?? [], plain.steps ?? []], draft.steps);
        return { ...draft, name, notes: note };
      })(),
      others,
    });
  } catch (error) {
    console.error('day-plan GET error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the day' }, { status: 500 });
  }
}

interface SendResult {
  athleteId: string;
  name: string;
  status: 'sent' | 'saved' | 'skipped' | 'failed';
  /** RACE_KEEPS_DAY, on a saved day: the watch was left alone, for a race (`kept`), or because the day has passed or was run. `detail` says why. */
  reason?: SkipReason | typeof RACE_KEEPS_DAY | 'push-failed' | 'save-failed' | 'not-yours' | 'too-many' | 'no-time-left';
  detail?: string | null;
  /** With 'push-failed': saved, and kept off the watch on purpose (lib/watch/monitor-only.ts). */
  monitorOnly?: true;
  /** With RACE_KEEPS_DAY: what keeps the day. */
  kept?: typeof KEPT_BY_RACE;
  /** 'band' when this trainee has no test yet and was priced from their band. */
  paceBasis?: PaceBasis;
  /**
   * The workouts this day had in their plan, which the saved one took the place of: all but one that is saved again as it was, by name ('' = no name). Not there
   * when the day was free, or nothing was saved. It is about the plan: on the watch, one that was already run stays.
   */
  replaced?: string[];
  /** With a day left as it is because it is not known what of it was run: what is there may be the earlier workout (lib/watch/old-stays). */
  oldStays?: true;
  code?: string;
  message?: string;
  days?: string[];
  unclearDays?: string[];
  /** Item 142: the workout is saved (and sent) and the message about it goes only after an approval. `messageLost`: it could not be put to the owner, so it is not sent. */
  messageWaits?: true;
  messageLost?: true;
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  /** The first save began: from there on nobody can promise that nothing was saved or sent. */
  let writing = false;
  /** Item 142: puts what the trainees would have been told to the owner. Also when the send stops in the middle: those it reached are on their watches. */
  let ask: (() => Promise<void>) | null = null;
  try {
    const body = await request.json().catch(() => ({}));
    const date = typeof body?.date === 'string' ? body.date : '';
    const asked: string[] = Array.isArray(body?.recipients)
      ? [...new Set((body.recipients as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()))]
      : [];
    const recipients = asked.slice(0, MOST_PER_SEND);
    const over = asked.slice(MOST_PER_SEND);
    let name = String(body?.workout?.name || '').trim();
    let notes = String(body?.workout?.notes || '').trim() || null;
    let steps = body?.workout?.steps as LibraryStep[] | undefined;
    const paceLane: unknown = body?.workout?.paceLane ?? null;
    if (!isCalendarDate(date) || !recipients.length || !name) {
      return NextResponse.json({ error: 'date, recipients and workout.name are required' }, { status: 400 });
    }
    if (asked.length > MOST_ASKED) {
      return NextResponse.json({ error: `At most ${MOST_PER_SEND} trainees in one send`, reason: 'too-many' }, { status: 400 });
    }
    // Anything but a boolean is refused: a "true" that is only text would really send.
    if (body?.dryRun != null && typeof body.dryRun !== 'boolean') {
      return NextResponse.json({ error: 'dryRun must be true or false', reason: 'bad-dry-run' }, { status: 400 });
    }
    // The same: a "false" that is only text would really tell them.
    if (body?.notifyAthletes != null && typeof body.notifyAthletes !== 'boolean') {
      return NextResponse.json({ error: 'notifyAthletes must be true or false', reason: 'bad-notify' }, { status: 400 });
    }
    // A part that is not what it should be is refused: read as "no", its message would go without a yes.
    if (body?.partOfMany !== undefined && typeof body.partOfMany !== 'boolean') {
      return NextResponse.json({ error: 'partOfMany must be true or false', reason: 'bad-part-of-many' }, { status: 400 });
    }
    // Refused rather than ignored: a send that asked to add never replaces.
    if (body?.mode != null && body.mode !== 'add') {
      return NextResponse.json({ error: 'mode must be "add"', code: 'bad-mode' }, { status: 400 });
    }
    const add = body?.mode === 'add';
    const important: unknown = body?.workout?.important ?? undefined;
    if (important !== undefined && typeof important !== 'boolean') {
      return NextResponse.json({ error: 'workout.important must be true or false', reason: 'bad-important' }, { status: 400 });
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      return NextResponse.json({ error: 'A workout needs at least one step' }, { status: 400 });
    }
    if (paceLane !== null) {
      if (paceLane !== 1 && paceLane !== 2 && paceLane !== 3) {
        return NextResponse.json({ error: 'workout.paceLane must be 1, 2 or 3', reason: 'bad-pace-lane' }, { status: 400 });
      }
      const wrong = validateWorkoutSteps(steps);
      if (typeof wrong === 'string') return NextResponse.json({ error: wrong, reason: 'bad-steps' }, { status: 400 });
    } else if (hasAbsolutePaces(steps)) {
      return NextResponse.json({ error: 'Steps must be relative to threshold, not absolute paces' }, { status: 400 });
    }
    // Refused rather than ignored: a send that asked for the check never goes out without it.
    const expected: unknown = body?.expected;
    if (expected !== undefined && !(Array.isArray(expected) && expected.every((x): x is string => typeof x === 'string'))) {
      return NextResponse.json({ error: 'expected must be a list of workout names' }, { status: 400 });
    }
    const expectedVersions: unknown = body?.expectedVersions;
    if (expectedVersions !== undefined && !isTexts(expectedVersions)) {
      return NextResponse.json({ error: 'expectedVersions must be a list of versions', code: 'bad_request' }, { status: 400 });
    }

    // Every recipient, checked before anything is written — a send that pushes to the
    // first three and then 403s on the fourth leaves a week nobody asked for.
    const access = await Promise.all(recipients.map(id => requireTraineeAccess(request, id)));
    const primaryDenied = access[0]?.denied;
    if (primaryDenied) return primaryDenied;
    // Whose trainee somebody is was not read: that is not "not yours". Nothing is saved or sent for anybody.
    const unread = access.find(a => a.denied && a.denied.status >= 500)?.denied;
    if (unread) return unread;
    const caller = access[0]!.caller;

    const supabase = createServerClient();
    if (add && !(await addsOn(caller.athleteId, supabase))) return NextResponse.json({ error: 'A second workout on a day is off', code: 'add-off' }, { status: 409 });
    let review: string[] = [];
    if (paceLane !== null) {
      const lane = paceLane as Lane;
      // The packs by marathon goal, as the club week numbers them. Not clear = refused, never a guess; a failed read throws.
      const referenceSec = (await loadPackReferences(supabase))?.[lane];
      if (!referenceSec) return packsUnclear();
      ({ name, notes, steps, review } = fromClubPaces({ name, notes, steps: steps as WorkoutStep[] }, lane, referenceSec));
      if (hasAbsolutePaces(steps)) {
        return NextResponse.json({ error: 'Steps must be relative to threshold, not absolute paces' }, { status: 400 });
      }
    }
    const dryRun = body?.dryRun === true;
    const weekStart = planWeekStartOf(date);
    const dayOfWeek = dayOfWeekOf(date);
    const allowed = recipients.filter((_, i) => !access[i]!.denied);
    // Past the limit: nothing is written for them, and the answer says so by name. A name goes only to a caller who
    // may see that trainee, as for everybody else in the list.
    const overAccess = await Promise.all(over.map(id => requireTraineeAccess(request, id)));
    const overAllowed = over.filter((_, i) => !overAccess[i]!.denied);

    const [trainees, thresholds, weeks, adjusts] = await Promise.all([
      // Not read is not "no test" (the band's pace would go to the watch), nor "no paces set by hand": it stops here too.
      loadTrainees(supabase, [...allowed, ...overAllowed], { orThrow: true }),
      loadThresholdSources(supabase, allowed, { orThrow: true }),
      // Written back below with this day in it, so a failed read stops here: nothing saved, nothing sent.
      loadTraineeWeeks(supabase, allowed, weekStart, { orThrow: true, skipTakenBack: true }),
      loadPaceAdjusts(supabase, allowed, weekStart, { orThrow: true }),
    ]);
    if ((expected !== undefined || expectedVersions !== undefined) && !dryRun) {
      const primary = recipients[0]!;
      const now = onDay(weeks[primary]?.workouts, dayOfWeek);
      const existing = namesOf(now.map(w => w.name));
      const existingVersions = versionsOf(now);
      // Without `workout.important` the mark there is kept, so a mark that came since is nothing this write replaces.
      const compared = (list: string[]) => (typeof important === 'boolean' ? list : list.map(withoutMarks));
      if ((expected !== undefined && !sameNames(existing, namesOf(expected as string[])))
        || (expectedVersions !== undefined && !sameVersions(compared(existingVersions), compared(expectedVersions as string[])))) {
        return NextResponse.json({
          error: 'The day holds something else', code: 'day-changed', athleteId: primary, existing,
          ...(expectedVersions !== undefined ? { existingVersions } : {}),
        }, { status: 409 });
      }
    }
    const byId = new Map(trainees.map(t => [t.id, t]));
    const dayFull = () => NextResponse.json({ error: 'The day already has two workouts', code: 'day-full', athleteId: recipients[0] }, { status: 409 });
    if (add && countOn(weeks[recipients[0]!]?.workouts ?? [], dayOfWeek) >= MOST_ON_A_DAY) return dayFull();

    const decisions = decideRecipients(sendCandidates({
      ids: allowed, primaryId: recipients[0] ?? null, trainees: byId, thresholds, weeks, dayOfWeek,
    }));

    const results: SendResult[] = [...access, ...overAccess].flatMap((a, i): SendResult[] => (
      a.denied ? [{ athleteId: asked[i]!, name: '', status: 'skipped', reason: 'not-yours' }] : []));
    // 'failed', not 'skipped': the apps on phones read an unknown skip as "not active in the academy", and an unknown
    // failure as "not saved and not sent", which is what happened.
    const tooMany = overAllowed.map((id): SendResult => ({ athleteId: id, name: byId.get(id)?.name ?? '', status: 'failed', reason: 'too-many' }));
    results.push(...tooMany);

    // No row of their own yet: they were following the senior week, so their new row starts as
    // that week at their pace, and this day is merged into it (BL7). Read for everybody before
    // the first write: one that fails stops the send with nothing saved and nothing sent.
    // An academy-only trainee and a youth followed no club week (R2-06): theirs starts empty. The whole club
    // week is the coach's own choice (copy-week), never a side effect of one workout.
    const seeds = new Map<string, ParsedWorkout[]>();
    const unwritten = decisions.flatMap(d => (d.action === 'send' && !weeks[d.id]?.planId ? [d] : []));
    const noClub = await noClubWeekIds(supabase, unwritten.map(d => d.id));
    await Promise.all(unwritten.map(async (d) => {
      const club = noClub.has(d.id) ? [] : await loadSeniorSeed(supabase, d.id, weekStart, d.thresholdSec, { orThrow: true, clearPacks: true });
      // With their pace update, as the workout that is sent: the other days are their own week from now on.
      seeds.set(d.id, club.map((w) => applyPaceAdjust(w, d.thresholdSec, adjusts[d.id] ?? {})));
    }));
    /** What the day has in the plan now, by name: rest is no workout. */
    const plainOf = (w: ParsedWorkout) => JSON.parse(JSON.stringify([w.name, w.steps]));
    const wasThere = (base: ParsedWorkout[] | undefined, now: ParsedWorkout[] = []) => namesOf(onDay(base, dayOfWeek)
      .filter((w) => w.steps?.length && !onDay(now, dayOfWeek).some((n) => isDeepStrictEqual(plainOf(n), plainOf(w)))).map((w) => w.name));
    // With no week of their own yet, the day they follow is the one it would go beside.
    if (add && !weeks[recipients[0]!]?.planId && countOn(seeds.get(recipients[0]!) ?? [], dayOfWeek) >= MOST_ON_A_DAY) return dayFull();
    // Not read = nothing is saved or sent: the new workout could take the key of one that was already run. A week that was taken back
    // has no plan here, and is saved over the same row (writeIndividualWeek), which has its records.
    const rowId = add ? weeks[recipients[0]!]?.planId ?? (await traineeRowOf(supabase, weekStart, recipients[0]!))?.id : undefined;
    const recorded = rowId ? await lastPartOnRecord(supabase, recipients[0]!, rowId, dayOfWeek) : 0;
    // A trainee's workout for the day, and their week with it in: what the send saves, and what the trial shows.
    // Their own threshold, then their pace update — the same function and marker as the
    // stored weeks (coach-tools.ts), so a later update moves this session by the difference.
    // No update: `applyPaceAdjust` hands the workout back untouched.
    // Band-priced (no test yet): the session says so, on the watch and in the app.
    const written = (decision: Extract<(typeof decisions)[number], { action: 'send' }>) => {
      const sessionNotes = decision.basis === 'band' ? withBandNote(notes) : notes;
      const plain = resolveLibraryWorkout({ name, notes: sessionNotes, steps: steps! }, { thresholdPaceSec: decision.thresholdSec, dayOfWeek });
      const resolved = plain ? applyPaceAdjust(withPacedFor(plain, decision.thresholdSec), decision.thresholdSec, adjusts[decision.id] ?? {}) : null;
      if (!resolved) return null;
      const week = weeks[decision.id] ?? { planId: null, workouts: [] };
      const base = week.planId ? week.workouts : seeds.get(decision.id) ?? [];
      const mine = typeof important === 'boolean' ? { ...resolved, important } : resolved;
      return { week, base, parsed: normalizeParsedWorkouts({ workouts: add && decision.id === recipients[0] ? addToDay(base, mine, recorded) : mergeDay(base, mine) }) };
    };

    // `watchPreview`: what each watch would get, when `watch_send_preview` is on for the coach. Not read = no field, never a guess.
    let watch: { copies: PreviewCopy[] } | undefined;
    if (dryRun && body?.watchPreview === true && await previewOn(caller.athleteId, supabase)) {
      const own = new Map(decisions.flatMap((d) => {
        const w = d.action === 'send' ? written(d) : null;
        return w ? [[d.id, { planId: w.week.planId, day: (w.parsed.workouts as ParsedWorkout[]).filter((x) => x.dayOfWeek === dayOfWeek) }] as const] : [];
      }));
      watch = await ownDayPreview(supabase, [...own.keys()], weekStart, (id) => own.get(id) ?? null)
        .then((copies) => ({ copies }), (e) => { console.error('day-plan watch preview error:', errorCode(e)); return undefined; });
    }
    // Here and not earlier: packs that are not clear refuse the trial as they refuse the send.
    const replaces = dryRun ? decisions.flatMap((d) => {
      const names = d.action === 'send' && !(add && d.id === recipients[0]) ? wasThere(written(d)?.base, written(d)?.parsed.workouts as ParsedWorkout[] | undefined) : [];
      return names.length ? [{ athleteId: d.id, names }] : [];
    }) : [];
    if (dryRun) return NextResponse.json({ dryRun: true, workout: { name, notes, steps, review }, ...(replaces.length ? { replaces } : {}), ...(watch ? { watch } : {}), ...(tooMany.length ? { tooMany: tooMany.map(({ athleteId, name: who }) => ({ athleteId, name: who })) } : {}) });

    // Garmin needs the token, which the roster read deliberately does not carry around.
    const sendIds = decisions.filter(d => d.action === 'send').map(d => d.id);
    const { data: tokens, error: tokensError } = sendIds.length
      ? await supabase.from('athletes').select('id, name, garmin_auth, is_academy, group_id, groups!group_id(pace_profile)').in('id', sendIds)
      : { data: [] as any[], error: null };
    // Not read is not "no watch": nothing is saved and nothing is sent.
    if (tokensError) throw tokensError;
    const athleteRow = new Map(((tokens || []) as any[]).map(a => [String(a.id), a]));

    const quiet = body?.notifyAthletes === false;
    // Item 142: to more than one trainee it is a group message. The plans and the watches go now, and what each would have been told
    // waits for the owner's yes, all of it as one question (lib/watch/group-message). Not known = it waits too.
    const unsaid = (sendIds.length > 1 || body?.partOfMany === true) && await watchMessageHeld();
    const handed: Handed[] = [];
    const tellSaved = async (saved: Parameters<typeof notifyPlanSaved>[0]) => {
      if (quiet) return;
      if (unsaid) handed.push({ message: planSavedMessage(saved), updated: saved.failedWatch, weeks: [weekStart] }); else await notifyPlanSaved(saved);
    };
    if (unsaid) ask = async () => {
      ask = null;
      if (!handed.length) return;
      const { waits, lost } = await askForMany(supabase, handed, { packKey: `academy-day:${date}:${caller.athleteId ?? ''}`, askAs: academyDayAsk(date), own: { today: israelToday() } });
      for (const r of results) if (waits.has(r.athleteId)) r.messageWaits = true; else if (lost.has(r.athleteId)) r.messageLost = true;
    };

    let assigned = 0;
    let watchFailed = 0;
    const told: Array<{ athleteId: string; onWatch: boolean }> = [];
    /** The thread has one line a day, so after an add it names both. */
    const dayNames = new Map<string, string>();
    for (const decision of decisions) {
      const who = byId.get(decision.id);
      const label = who?.name ?? '';
      if (decision.action === 'skip') {
        results.push({ athleteId: decision.id, name: label, status: 'skipped', reason: decision.reason });
        continue;
      }
      if (Date.now() - startedAt >= STOP_AFTER_MS) {
        results.push({ athleteId: decision.id, name: label, status: 'failed', reason: 'no-time-left' });
        continue;
      }

      const mine = written(decision);
      if (!mine) {
        results.push({ athleteId: decision.id, name: label, status: 'skipped', reason: 'no-test' });
        continue;
      }
      const { week, base, parsed } = mine;
      const adds = add && decision.id === recipients[0];
      let planId = week.planId;
      // Published by the send itself, watch or not (plan-status.ts sentPlanStatus): a
      // draft is invisible to run detail, the feed badge and the matcher.
      const status = sentPlanStatus({ otherDays: parsed.workouts.some(w => w.dayOfWeek !== dayOfWeek) });
      // Through the plan builder, the only plan writer (owner decision 2026-11-22): the
      // trainee's newest row, recorded as their published version of the week.
      // `from`: this day is what is written, always; the others as they are by then, not as they were read above.
      writing = true;
      const write = await writeIndividualWeek(supabase, {
        athleteId: decision.id, weekStart, parsed, status, by: caller.athleteId ?? null, planId, from: adds ? base : base.filter(w => w.dayOfWeek !== dayOfWeek),
        takenBackIsEmpty: { hadWeek: !!week.planId }, ...(adds ? { ifChanged: 'stop' as const } : {}),
      });
      // Somebody saved the day after it was read above. The first recipient is the first to be written, so nothing was.
      if (adds && write.changed) {
        return NextResponse.json({ error: 'The day holds something else', code: 'day-changed', athleteId: decision.id }, { status: 409 });
      }
      if (write.error || !write.planId) {
        results.push({ athleteId: decision.id, name: label, status: 'failed', reason: 'save-failed', detail: write.error ?? null });
        continue;
      }
      planId = write.planId;
      const names = adds ? [] : wasThere(base, parsed.workouts as ParsedWorkout[]);
      const replaced = names.length ? { replaced: names } : {};
      const others = write.stored.workouts.filter(w => w.dayOfWeek !== dayOfWeek).length;
      assigned += 1;
      if (adds) dayNames.set(decision.id, namesOf(onDay(write.stored.workouts as ParsedWorkout[], dayOfWeek).filter((w) => w.steps?.length).map((w) => w.name)).filter(Boolean).join(' + '));

      const athlete = athleteRow.get(decision.id);
      if (!athlete?.garmin_auth) {
        // Saved anyway: their app and their adherence read the plan row, and a trainee on
        // Strava has a session to follow even with no watch to put it on.
        results.push({ athleteId: decision.id, name: label, status: 'saved', ...(decision.basis === 'band' || decision.basis === 'coach' ? { paceBasis: decision.basis } : {}), ...replaced });
        told.push({ athleteId: decision.id, onWatch: false });
        // No watch told them, so the app does (launch BL8).
        await tellSaved({ athleteId: decision.id, actorId: caller.athleteId, date, days: 1, failedWatch: false });
        continue;
      }

      // Only this day's part(s) go to Garmin. `pushWeekToAthlete` replaces whatever this
      // plan put on that DATE before, so the rest of the week on the watch is untouched.
      const today = write.stored.workouts.filter(w => w.dayOfWeek === dayOfWeek) as ParsedWorkout[];
      const push = await pushWeekToAthlete({
        supabase,
        athlete,
        plannedWorkouts: today,
        weekStartDate: weekStart,
        planId,
        // Priced from the trainee's own test, so a pace alert is set to a number that is
        // theirs — the one case the planner's veto exists for does not arise here.
        paceTarget: await paceAlertsFor(athlete, supabase),
        from: 'academy-day',
        cleanDayOnce: true,
        ...(unsaid ? { notify: false, ...(quiet ? {} : { hand: (message: Handed['message'], updated: boolean) => { handed.push({ message, updated, weeks: [weekStart] }); } }) } : { notify: !quiet }),
        sayHeld: adds ? 'keys' : true,
      });
      // The one that was added is the last of its day. Taken for one that was already run, it is not on the watch, whatever else went.
      const added = adds ? today.reduce<ParsedWorkout | null>((a, w) => (!a || (w.partIndex ?? 0) > (a.partIndex ?? 0) ? w : a), null)?.workoutKey : undefined;
      if (push.status === 'success' && !push.nothingSent && added && push.heldKeys?.includes(added)) {
        await setIndividualPlanStatus(supabase, planId, others ? 'partial' : 'pushed');
        results.push({ athleteId: decision.id, name: label, status: 'saved', reason: RACE_KEEPS_DAY, detail: push.ranUnclear?.length ? ranUnclearText(push.ranUnclear, push.sentDates) : NOTHING_LEFT_TO_SEND.error, ...stayedAnswer({ ranUnclear: push.ranUnclear, sentDates: push.sentDates }), ...(decision.basis === 'band' || decision.basis === 'coach' ? { paceBasis: decision.basis } : {}), ...replaced });
        told.push({ athleteId: decision.id, onWatch: false });
        await tellSaved({ athleteId: decision.id, actorId: caller.athleteId, date, days: 1, failedWatch: false });
      } else if (push.nothingSent) {
        results.push({ athleteId: decision.id, name: label, status: 'saved', reason: RACE_KEEPS_DAY, ...(push.behind ? { detail: push.ranUnclear?.length ? ranUnclearText(push.ranUnclear, push.sentDates) : NOTHING_LEFT_TO_SEND.error, ...stayedAnswer({ ranUnclear: push.ranUnclear, sentDates: push.sentDates }) } : { kept: KEPT_BY_RACE, detail: RACE_KEEPS_DAY_MESSAGE }), ...(decision.basis === 'band' || decision.basis === 'coach' ? { paceBasis: decision.basis } : {}), ...replaced });
        told.push({ athleteId: decision.id, onWatch: false });
        await tellSaved({ athleteId: decision.id, actorId: caller.athleteId, date, days: 1, failedWatch: false });
      } else if (push.status === 'success') {
        await setIndividualPlanStatus(supabase, planId, others ? 'partial' : 'pushed');
        results.push({ athleteId: decision.id, name: label, status: 'sent', ...stayedAnswer({ ranUnclear: push.ranUnclear, sentDates: push.sentDates }), ...(decision.basis === 'band' || decision.basis === 'coach' ? { paceBasis: decision.basis } : {}), ...replaced });
        told.push({ athleteId: decision.id, onWatch: true });
      } else if (push.monitorOnly) {
        // Marked "monitoring only": the day is saved and nothing went, on purpose. 'push-failed' as below, for the installed apps
        // read any other word as "sent" or "nothing was saved"; no alert, and the plan is not marked as one that failed.
        results.push({ athleteId: decision.id, name: label, status: 'failed', reason: 'push-failed', detail: push.error ?? null, monitorOnly: true, ...replaced });
        told.push({ athleteId: decision.id, onWatch: false });
        await tellSaved({ athleteId: decision.id, actorId: caller.athleteId, date, days: 1, failedWatch: false });
      } else if (push.busy) {
        // The day is saved; another send of it is still running, so this one wrote nothing to the
        // watch. The plan's status is that send's to write. The coach sends again. 'push-failed' is the
        // only reason the app reads as "saved, not on the watch"; any other says nothing was saved.
        results.push({ athleteId: decision.id, name: label, status: 'failed', reason: 'push-failed', detail: SEND_RUNNING_MESSAGE, ...replaced });
        await tellSaved({ athleteId: decision.id, actorId: caller.athleteId, date, days: 1, failedWatch: false });
      } else {
        await setIndividualPlanStatus(supabase, planId, sentPlanStatus({ otherDays: others > 0, delivered: false }));
        results.push({ athleteId: decision.id, name: label, status: 'failed', reason: 'push-failed', detail: push.error ?? null, ...replaced });
        await tellSaved({ athleteId: decision.id, actorId: caller.athleteId, date, days: 1, failedWatch: true });
        watchFailed += 1;
      }
    }
    if (assigned) revalidateWeeklyPlans();
    await ask?.();
    // One alert for the send, as push-workouts does; the coach may be off this screen by now.
    await alertAcademyWatchFailed({ about: weekStart, failed: watchFailed, total: watchFailed + told.filter((x) => x.onWatch).length });

    // The day in each trainee's thread — one line per day, edited in place on a resend
    // (academyDayWorkoutMessageId). Best-effort: no Stream, no line; the day is still sent.
    // A quiet send adds no line: it only corrects the one the day already has.
    if (told.length) {
      let stream: ReturnType<typeof getStreamServerClient> | null = null;
      try { stream = getStreamServerClient(); } catch { stream = null; }
      if (stream && caller.athleteId) {
        const [, mm, dd] = date.split('-');
        await Promise.all(told.map(({ athleteId: id, onWatch }) => postAcademyDayWorkout(stream!, supabase, {
          athleteId: id,
          authorStreamId: caller.athleteId!,
          date,
          text: `📅 ${DAY_WORD[dayOfWeek]} ${Number(dd)}.${Number(mm)} · ${dayNames.get(id) || name}${onWatch ? ' — נשלח לשעון' : ' — בתוכנית שלך'}`,
          onlyUpdate: quiet,
        })));
      }
    }

    // The book: the entry this came from is used once per trainee who got it.
    const entryId = typeof body?.entryId === 'string' ? body.entryId : null;
    if (entryId && assigned) {
      const { data: row } = await supabase.from('academy_workout_library').select('use_count').eq('id', entryId).maybeSingle();
      if (row) {
        await supabase.from('academy_workout_library')
          .update({ use_count: Number(row.use_count || 0) + assigned, last_used_at: new Date().toISOString() })
          .eq('id', entryId);
      }
    }

    return NextResponse.json({ date, weekStart, weekEnd: addDaysToDateStr(weekStart, 6), assigned, results, workout: { name, notes } });
  } catch (error) {
    await ask?.();
    // Thrown while the other days of a new week were read, before the first write.
    if (error instanceof PaceGroupsUnclearError) return packsUnclear();
    console.error('day-plan POST error:', errorCode(error));
    // As in missed-week: the code is a promise that nothing was saved and nothing was sent, for anybody.
    return NextResponse.json({ error: 'Failed to send', ...(writing ? {} : { code: 'save-failed' }) }, { status: 500 });
  }
}
