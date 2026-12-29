/**
 * The reads and writes behind the coach tools (lib/academy/coach-tools.ts decides; this
 * fetches and saves). Server-only.
 *
 * Every read degrades rather than throws, the academy's rule: the tables are migrated by
 * hand, and migration 141 (`academy_coach_decisions`) ships AFTER this code. Without it the
 * suggestions still appear and a pace update still re-resolves the planned weeks; what is
 * missing is the record — no "your coach updated your paces" card, no cross-device snooze,
 * and later copies do not know about the update. `stored: false` says so to the client.
 */

import { withoutPacedFor } from '@/lib/academy/paced-for';
import { dayReportOf } from '@/lib/feedback/day-report';
import { setIndividualPlanStatus, writeIndividualWeek } from '@/lib/plan-builder/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { isMissingColumn, isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { readAllRows } from '@/lib/supabase/paginate';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { pushWeekToAthlete, type PushWeekInput } from '@/lib/garmin/push-week';
import { RAN_UNCLEAR, stayedAnswer } from '@/lib/watch/old-stays';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { withoutAccountMark } from '@/lib/garmin/account-change';
import { isWhatWasSent } from '@/lib/garmin/watch-text';
import { bodyRev } from '@/lib/plan-builder/draft-version';
import { sentPlanStatus } from '@/lib/plans/plan-status';
import { PlanNotRead, splitGivenPlans, takenBackIds, type GivenPlanRow } from '@/lib/plans/given-plan';
import { isManualPlan } from '@/lib/plans/scope-server';
import { weekVersionOf } from '@/lib/plan-builder/week-version';
import type { ParsedWorkout } from '@/lib/ai/types';
import { errorCode } from '@/lib/errors/swallowed';
import { thresholdPaceSec } from './tests';
import { computeAcademyWeekAdherence, type WorkoutAdherenceRow } from './report';
import { complianceOf } from './compliance';
import { rowExcuse, writtenRange, type BoardRowContext } from './board';
import { DATA_FEED_COLUMNS, DATA_FEED_COLUMNS_FALLBACK, feedBroken, runFeed, type FeedRow } from './data-feed';
import { paceAlertsFor } from './pace-alerts';
import type { PaceUpdateCard } from './coach-tools-payload';
import {
  activeAdjust, adjustInWeek, applyPaceAdjust, isLongRun, paceKindOf, squareLabel,
  type CoachDecision, type DecisionKind, type PaceAdjust, type PaceSession, type TraineeNote, type WeekOfSessions,
} from './coach-tools';
import type { OwedDays } from './pace-update-work';
import { alertAcademyWatchFailed } from './watch-failed-alert';
import { PRICING_PROTOCOLS, pricingRows, type PricingSource } from './coach-baseline';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const DECISIONS_TABLE = 'academy_coach_decisions';

/** How many plan weeks back the evidence reaches (this week included). */
export const EVIDENCE_WEEKS = 6;

// ── The test each trainee is measured against ─────────────────────────────────────────

export interface TestBasis {
  thresholdSec: number;
  testDate: string;
  /** 'coach' when it is the coach's baseline (coach-baseline.ts), not a test. */
  source?: PricingSource;
}

/**
 * The newest approved, non-excluded 30-minute test per trainee — the same rule as
 * `loadThresholds` in book-server.ts, with its date, because the date is what resets the
 * suggestions. `orThrow`: for a caller that prices and writes a week by it.
 */
export async function loadTestBasis(supabase: Db, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<Record<string, TestBasis | null>> {
  const out: Record<string, TestBasis | null> = Object.fromEntries(athleteIds.map(id => [id, null]));
  if (!athleteIds.length) return out;
  const read = (columns: string) => readAllRows<Record<string, unknown>>((from, to) => supabase
    .from('academy_tests')
    .select(columns)
    .in('athlete_id', athleteIds)
    .in('protocol', [...PRICING_PROTOCOLS])
    .order('test_date', { ascending: false }).order('id').range(from, to));
  let { data, error }: { data: any[] | null; error: unknown } = await read('athlete_id, test_date, protocol, duration_sec, distance_m, excluded_reason, status');
  if (error && isMissingColumn(error)) {
    ({ data, error } = await read('athlete_id, test_date, protocol, duration_sec, distance_m, excluded_reason'));
  }
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  if (error || !data) return out;
  for (const row of pricingRows(data as any[])) {
    if (out[row.athlete_id]) continue;
    const pace = thresholdPaceSec({ durationSec: row.duration_sec, distanceM: row.distance_m });
    if (pace && pace > 0) out[row.athlete_id] = { thresholdSec: Math.round(pace), testDate: String(row.test_date).slice(0, 10), source: row.source };
  }
  return out;
}

// ── Decisions (migration 141) ─────────────────────────────────────────────────────────

/** `orThrow`: for a caller that writes a week by the pace update these hold. */
export async function loadDecisions(supabase: Db, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<{ stored: boolean; rows: CoachDecision[] }> {
  if (!athleteIds.length) return { stored: true, rows: [] };
  try {
    const { data, error } = await supabase
      .from(DECISIONS_TABLE)
      .select('athlete_id, kind, action, basis_test_date, week_start, changes, reason, created_at, coach:athletes!coach_id(name)')
      .in('athlete_id', athleteIds)
      .order('created_at', { ascending: true });
    if (error) {
      if (opts.orThrow && !isSchemaMissing(error)) throw error;
      if (!isMissingTable(error)) console.error('academy_coach_decisions read failed:', errorCode(error));
      return { stored: false, rows: [] };
    }
    return {
      stored: true,
      rows: ((data || []) as any[]).map(r => ({
        athleteId: String(r.athlete_id),
        kind: r.kind as DecisionKind,
        action: String(r.action),
        basisTestDate: r.basis_test_date ? String(r.basis_test_date).slice(0, 10) : null,
        weekStart: r.week_start ? String(r.week_start).slice(0, 10) : null,
        changes: (r.changes && typeof r.changes === 'object' ? r.changes : null) as PaceAdjust | null,
        reason: r.reason ?? null,
        createdAt: String(r.created_at),
        coachName: (Array.isArray(r.coach) ? r.coach[0]?.name : r.coach?.name) ?? null,
      })),
    };
  } catch (err) {
    if (opts.orThrow) throw err;
    console.error('academy_coach_decisions read threw:', errorCode(err));
    return { stored: false, rows: [] };
  }
}

export interface DecisionRow {
  /** Chosen by a caller that writes to the row again. */
  id?: string;
  athleteId: string;
  coachId: string | null;
  kind: DecisionKind;
  action: string;
  basisTestDate: string | null;
  weekStart: string | null;
  changes?: PaceAdjust | null;
  /** What the trainee card and the history say: structured, the words are the client's. */
  evidence?: unknown;
}

/** True when written; false when 141 is not there (or the write failed — logged). */
export async function recordDecision(supabase: Db, row: DecisionRow): Promise<boolean> {
  return (await recordDecisionOnce(supabase, row)) === 'stored';
}

/** The same, for a row whose id the caller chose: 'exists' when another call wrote that decision first. */
export async function recordDecisionOnce(supabase: Db, row: DecisionRow): Promise<'stored' | 'exists' | 'failed'> {
  try {
    const { error } = await supabase.from(DECISIONS_TABLE).insert({
      ...(row.id ? { id: row.id } : {}),
      athlete_id: row.athleteId,
      coach_id: row.coachId,
      kind: row.kind,
      action: row.action,
      basis_test_date: row.basisTestDate,
      week_start: row.weekStart,
      changes: row.changes ?? {},
      evidence: row.evidence ?? {},
    });
    if (error) {
      if (row.id && error.code === '23505') return 'exists';
      if (!isMissingTable(error)) console.error('academy_coach_decisions write failed:', errorCode(error));
      return 'failed';
    }
    return 'stored';
  } catch (err) {
    console.error('academy_coach_decisions write threw:', errorCode(err));
    return 'failed';
  }
}

// ── Evidence: the last weeks, graded ──────────────────────────────────────────────────

export interface TraineeEvidence {
  /** Own-plan weeks only, newest first. */
  weeks: WeekOfSessions[];
  /** Completed sessions with a readable work pace, for the pace detector. */
  paceSessions: PaceSession[];
}

/** The pace of the work as run against the band it was planned in, as the week board reads it. */
function workReading(row: WorkoutAdherenceRow): { planned: number; actual: number } | null {
  const wp = row.workPace;
  if (wp && wp.actual > 0 && wp.min > 0) {
    // The week board's guard: a reading off the warmup is not the work.
    if (row.pace.plannedMin == null || Math.abs(wp.min - row.pace.plannedMin) <= 10) {
      return { planned: (wp.min + (wp.max || wp.min)) / 2, actual: wp.actual };
    }
  }
  // The rep search's reading of the WORK band (workPaceOf takes the first verifiable block,
  // which on a structured session is the warmup): the requirement written at the work band.
  const work = row.pace.plannedMin
    ? (row.detail?.efforts?.requirements ?? []).find(q => q.verifiable && q.paces.length > 0
      && Math.abs(q.paceMin - (row.pace.plannedMin as number)) <= 10)
    : null;
  if (work) {
    return { planned: (work.paceMin + work.paceMax) / 2, actual: work.paces.reduce((a, b) => a + b, 0) / work.paces.length };
  }
  if (row.pace.actual && row.pace.plannedMin && row.pace.comparedMin != null && row.pace.comparedMin === row.pace.plannedMin) {
    return { planned: (row.pace.plannedMin + (row.pace.plannedMax ?? row.pace.plannedMin)) / 2, actual: row.pace.actual };
  }
  return null;
}

/** What excuses a day not run (board.ts rowExcuse), per trainee. A read that fails excuses nobody. */
async function loadExcuses(supabase: Db, athleteIds: string[], today: string): Promise<Map<string, BoardRowContext>> {
  const read = (feed: string) => supabase.from('athletes').select(`id, academy_joined_on, ${feed}`).in('id', athleteIds);
  let res = await read(DATA_FEED_COLUMNS);
  if (res.error && isMissingColumn(res.error)) res = await read(DATA_FEED_COLUMNS_FALLBACK);
  const rows = (res.error ? [] : res.data ?? []) as unknown as Array<FeedRow & { id: string; academy_joined_on: string | null }>;
  return new Map(rows.map((r) => {
    const feed = runFeed(r);
    return [r.id, {
      joinedOn: r.academy_joined_on?.slice(0, 10) ?? null,
      feedLostOn: feedBroken(feed) && feed.days != null ? addDaysToDateStr(today, -feed.days) : null,
    }];
  }));
}

/**
 * The last `EVIDENCE_WEEKS` plan weeks of these trainees, graded by the same engine as the
 * week board (so a red square here is the red strip there), reduced to what the detectors
 * read. Only weeks the trainee has their OWN plan in: a club week is graded against a
 * squad's lane, not against this trainee's paces.
 * `onUnread`: a week, or whose week it was, could not be read, so what is not in the answer is not known (R119-06).
 */
export async function loadEvidence(
  supabase: Db,
  athleteIds: string[],
  thresholds: Record<string, number | null>,
  today = israelToday(),
  onUnread?: () => void,
): Promise<Record<string, TraineeEvidence>> {
  const out: Record<string, TraineeEvidence> = Object.fromEntries(athleteIds.map(id => [id, { weeks: [], paceSessions: [] }]));
  if (!athleteIds.length) return out;
  const thisWeek = planWeekStartOf(today);
  const weeks = Array.from({ length: EVIDENCE_WEEKS }, (_, i) => addDaysToDateStr(thisWeek, -7 * i));

  const [{ data: own, error: ownError }, excuses] = await Promise.all([
    supabase
      .from('weekly_plans')
      .select('id, athlete_id, week_start_date, status, parsed_workouts')
      .in('athlete_id', athleteIds)
      .gte('week_start_date', weeks[weeks.length - 1])
      .lte('week_start_date', thisWeek),
    loadExcuses(supabase, athleteIds, today),
  ]);
  if (ownError) {
    console.error('coach-tools own weeks not read:', ownError.code);
    onUnread?.();
  }
  // As the report below reads them: with a week taken back, what it grades is the club's.
  // A race written by hand is not such a week, so one that is not known must not leave every trainee's weeks unread.
  const { given, unread } = await splitGivenPlans(supabase, ((own || []) as any[]).filter(r => !isManualPlan(r)));
  // A draft that may have been sent: whether that week was theirs is not known.
  if (unread.length) onUnread?.();
  const hasOwn = new Set(given.map(r => `${r.athlete_id}:${String(r.week_start_date).slice(0, 10)}`));

  // No `showSecond`: every session here is a counted square of a "done of planned" strip, or evidence for a missed week.
  const reports = await Promise.all(weeks.map(weekStart => computeAcademyWeekAdherence({
    weekStart, onlyAthleteIds: athleteIds, keepDetail: true,
  }).catch((err) => { console.error('coach-tools evidence week failed:', weekStart, errorCode(err)); onUnread?.(); return null; })));

  reports.forEach((report, wi) => {
    const weekStart = weeks[wi];
    for (const a of report?.athletes ?? []) {
      if (!hasOwn.has(`${a.athleteId}:${weekStart}`)) continue;
      const T = thresholds[a.athleteId] ?? null;
      const bucket = out[a.athleteId];
      if (!bucket) continue;
      // With the days' other workouts (same-day.ts), in the week's order, but for one nobody can judge.
      const others = (a.week.sameDay ?? []).filter((o) => !o.notJudged);
      const sessions = a.week.workouts.flatMap((w) => [...(w.notJudged ? [] : [w]), ...others.filter((o) => o.date === w.date)]).map((row) => {
        const raw = row.detail?.workout;
        const plannedM = (row.distance.plannedMin + row.distance.plannedMax) / 2 || null;
        const excused = !row.completed && !!rowExcuse(row.date, today, false, { ...excuses.get(a.athleteId), optional: !!raw?.optional });
        const color = excused ? 'grey' as const : complianceOf({
          date: row.date,
          today,
          completed: row.completed,
          plannedM,
          actualM: row.distance.actual,
          plannedSec: row.duration.planned || null,
          actualSec: row.duration.actual,
          plannedInTime: !!row.byMinutes || (!row.duration.estimated && !(plannedM && plannedM > 0)),
          ...(row.noDistance ? { noDistance: true as const } : {}),
          range: writtenRange(row),
        }).color;
        // Its paces are not known this time: no evidence from it, and the coach is told so.
        if (row.scoreUnread) onUnread?.();
        else if (row.completed && T) {
          const reading = workReading(row);
          if (reading) {
            bucket.paceSessions.push({
              date: row.date,
              kind: paceKindOf(reading.planned, T),
              plannedSec: Math.round(reading.planned),
              actualSec: Math.round(reading.actual),
              avgHr: row.actual?.averageHr ?? null,
            });
          }
        }
        return {
          date: row.date,
          dayOfWeek: new Date(`${row.date}T12:00:00Z`).getUTCDay(),
          label: raw ? squareLabel(raw, T) : row.name,
          color,
          isLong: raw ? isLongRun(raw, T) : false,
          plannedM,
          ...(excused ? { excused: true as const } : {}),
        };
      });
      bucket.weeks.push({ weekStart, sessions });
    }
  });
  return out;
}

// ── The trainee's own words ───────────────────────────────────────────────────────────

/**
 * What a trainee wrote recently: the comments and pain flags on their runs, and their
 * messages in those threads. (The academy chat lives in Stream; it is not read here, so a
 * note written only in the chat does not preselect — the coach still reads it there.)
 * Throws on a failed read: "wrote nothing" is an answer the coach acts on.
 */
export async function loadNotes(supabase: Db, athleteIds: string[], sinceIso: string): Promise<Record<string, TraineeNote[]>> {
  const out: Record<string, TraineeNote[]> = Object.fromEntries(athleteIds.map(id => [id, []]));
  if (!athleteIds.length) return out;
  const [fb, msgs] = await Promise.all([
    readAllRows<Record<string, unknown>>((from, to) => supabase.from('workout_feedback')
      .select('id, athlete_id, garmin_activity_id, comment, pain, pain_detail, created_at')
      .in('athlete_id', athleteIds)
      .gte('created_at', sinceIso).order('id').range(from, to)),
    readAllRows<Record<string, unknown>>((from, to) => supabase.from('workout_feedback_messages')
      .select('sender_athlete_id, body, created_at')
      .in('sender_athlete_id', athleteIds)
      .gte('created_at', sinceIso).order('id').range(from, to)),
  ]);
  for (const { error } of [fb, msgs]) if (error && !isSchemaMissing(error)) throw error;
  for (const r of (fb.error ? [] : fb.data || []) as any[]) {
    if (dayReportOf({ run: r.garmin_activity_id, comment: r.comment })) continue; // it says what this screen knows, and no reason
    const text = [r.comment, r.pain_detail].filter(Boolean).join(' · ');
    if (text || r.pain) out[r.athlete_id]?.push({ text: text || '', at: String(r.created_at), pain: !!r.pain });
  }
  for (const r of (msgs.error ? [] : msgs.data || []) as any[]) {
    if (r.body) out[r.sender_athlete_id]?.push({ text: String(r.body), at: String(r.created_at) });
  }
  return out;
}

// ── Writing a week ────────────────────────────────────────────────────────────────────

export interface WeekWrite {
  athleteId: string;
  weekStart: string;
  /** The whole week as it should be stored. */
  workouts: ParsedWorkout[];
  /** The week it was built from, as it was read. A day changed by somebody else since is kept, or, where this changes it too, stops the write (`changed`). */
  from?: ParsedWorkout[];
  /** The days to (re)send to the watch. Empty = save only. */
  pushDays: number[];
  /** The staff member saving it (the workout library's switch is asked for them). */
  enteredBy: string | null;
  /** A week that was taken back is an empty one here (writeIndividualWeek). */
  takenBackIsEmpty?: { hadWeek: boolean };
  /** Only when they have no week yet (writeIndividualWeek). */
  firstBy?: string;
}

/** A week a pace update did not finish; `detail` = what the save or the send answered. */
export type UnfinishedWeek = OwedDays & { stage: 'save' | 'push'; detail?: string };

export interface WeekWriteResult {
  athleteId: string;
  weekStart: string;
  status: 'sent' | 'saved' | 'failed';
  /** Where a failure happened: the plan row, or the watch (the plan is saved). */
  stage?: 'save' | 'push';
  detail?: string | null;
  /** With `stage: 'save'`: the save got no answer, so the week may be stored all the same. */
  unclear?: true;
  /** Not written: somebody else changed these days between the read and the write. `weekVersion`: the week now. */
  changed?: number[];
  weekVersion?: string;
  /** What may be on the watch beside, or instead of, what was saved (lib/watch/old-stays). */
  oldStays?: true;
  code?: string;
  message?: string;
  days?: string[];
  unclearDays?: string[];
  /** With 'saved': the trainee is marked "monitoring only" (lib/watch/monitor-only.ts), so nothing went to the watch. */
  monitorOnly?: true;
}

/**
 * Save one trainee's week (update the newest row, else insert) and send the asked days
 * through `pushWeekToAthlete` — the same door as the book's send and "לשלוח שוב".
 * `onWatchFailed`: called instead of the staff alert when the watch did not take it. For a caller that writes many weeks
 * from one press and alerts once at the end. `hand`: the trainee's message is given to it and not sent (pushWeekToAthlete).
 */
export async function writeWeek(supabase: Db, write: WeekWrite, opts: { cleanDayOnce?: boolean; ifChanged?: 'stopAny'; onWatchFailed?: () => void; hand?: PushWeekInput['hand'] } = {}): Promise<WeekWriteResult> {
  const parsed = normalizeParsedWorkouts({ workouts: write.workouts });
  // A coach's write here is a send: published watch or not (plan-status.ts sentPlanStatus).
  const sentDays = new Set(write.pushDays);
  const status = sentPlanStatus({ otherDays: parsed.workouts.some(w => !sentDays.has(w.dayOfWeek)) });
  // Through the plan builder, the only plan writer (owner decision 2026-11-22): it writes the
  // trainee's row and records it as that trainee's published version.
  // A re-price with nothing to send leaves an existing row's status as it was.
  const saved = await writeIndividualWeek(supabase, { athleteId: write.athleteId, weekStart: write.weekStart, parsed, status, setStatusOnUpdate: sentDays.size > 0, enteredBy: write.enteredBy, from: write.from, ifChanged: opts.ifChanged ?? 'stop', takenBackIsEmpty: write.takenBackIsEmpty, ...(write.firstBy ? { firstBy: write.firstBy } : {}) });
  if (saved.error || !saved.planId) {
    return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'failed', stage: 'save', detail: saved.error ?? null, ...(saved.unclear ? { unclear: true as const } : {}), ...(saved.changed ? { changed: saved.changed, weekVersion: saved.weekVersion } : {}) };
  }
  const planId = saved.planId;
  revalidateWeeklyPlans();
  const days = new Set(write.pushDays);
  const toSend = saved.stored.workouts.filter(w => days.has(w.dayOfWeek));
  if (!toSend.length) return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'saved' };

  const { data: athlete, error: athleteError } = await supabase
    .from('athletes')
    .select('id, name, garmin_auth, is_academy, group_id, groups!group_id(pace_profile)')
    .eq('id', write.athleteId)
    .maybeSingle();
  // Saved, and whether they have a watch is not known: "not on the watch", never "they have none".
  if (athleteError) {
    console.error('[coach-tools] a saved week was not sent, its watch could not be read:', errorCode(athleteError));
    return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'failed', stage: 'push', detail: null };
  }
  if (!(athlete as any)?.garmin_auth) return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'saved' };
  const push = await pushWeekToAthlete({
    supabase: supabase as any,
    athlete: athlete as any,
    plannedWorkouts: toSend,
    weekStartDate: write.weekStart,
    planId,
    paceTarget: await paceAlertsFor(athlete as unknown as Parameters<typeof paceAlertsFor>[0], supabase as unknown as Parameters<typeof paceAlertsFor>[1]),
    cleanDayOnce: !!opts.cleanDayOnce,
    sayHeld: true,
    from: 'academy-tools',
    ...(opts.hand ? { notify: false, hand: opts.hand } : {}),
  });
  // A race written for them keeps every day of this send, or every day is behind: saved, and nothing went to the watch.
  const unclear = stayedAnswer({ ranUnclear: push.ranUnclear, sentDates: push.sentDates });
  if (push.nothingSent) return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'saved', ...unclear };
  // Nothing is owed to the watch either: a pace update does not come back to it.
  if (push.monitorOnly) return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'saved', monitorOnly: true };
  if (push.status === 'success') {
    const others = saved.stored.workouts.some(w => !days.has(w.dayOfWeek));
    await setIndividualPlanStatus(supabase, planId, others ? 'partial' : 'pushed');
    return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'sent', ...unclear };
  }
  // Another send of these days is still running: the plan's status is that one's to write.
  if (!push.busy) await setIndividualPlanStatus(supabase, planId, sentPlanStatus({ otherDays: true, delivered: false }));
  if (!push.busy) {
    if (opts.onWatchFailed) opts.onWatchFailed();
    else await alertAcademyWatchFailed({ about: write.athleteId, failed: 1, total: 1 });
  }
  return { athleteId: write.athleteId, weekStart: write.weekStart, status: 'failed', stage: 'push', detail: push.error ?? null };
}

/**
 * Whether the trainee's stored week is this very one, sent to them, and every asked day of it is on the watch as it
 * would be sent now. 'sent' / 'saved' = what a write would answer, with nothing left to do; null = write it (also when
 * it cannot be read: sending again replaces the day's workout, it does not add one).
 */
export async function weekAlreadyThere(supabase: Db, w: { athleteId: string; weekStart: string; workouts: ParsedWorkout[]; pushDays: number[] }): Promise<'sent' | 'saved' | null> {
  try {
    const { data: plans, error } = await supabase.from('weekly_plans').select('id, status, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID).eq('athlete_id', w.athleteId).eq('week_start_date', w.weekStart).order('created_at', { ascending: false });
    const row = ((plans ?? []) as Array<{ id: string; status: string | null; parsed_workouts: unknown }>).find(r => !isManualPlan(r)); // a race of their own is a row too
    if (error || !row || !['pushed', 'partial'].includes(String(row.status))) return null;
    const { workouts } = normalizeParsedWorkouts({ workouts: w.workouts });
    const held = (row.parsed_workouts as { workouts?: unknown } | null)?.workouts;
    // A week from before `pacedFor` holds the same workouts: it is not sent again for that.
    if (bodyRev(workouts.map(withoutPacedFor)) !== bodyRev(Array.isArray(held) ? held.map(withoutPacedFor) : held ?? [])) return null;
    const toSend = workouts.filter(x => w.pushDays.includes(x.dayOfWeek) && x.steps?.length);
    if (!toSend.length) return 'saved';
    const { data: athlete, error: unread } = await supabase.from('athletes').select('garmin_auth, is_academy, groups!group_id(pace_profile)').eq('id', w.athleteId).maybeSingle();
    const a = athlete as { garmin_auth?: unknown; is_academy?: boolean | null; groups?: { pace_profile?: unknown } | null } | null;
    if (unread || !a) return null;
    if (!a.garmin_auth) return 'saved';
    const { data: sent, error: unsent } = await supabase.from('workout_deliveries').select('workout_date, workout_key, workout_data')
      .eq('plan_id', row.id).eq('athlete_id', w.athleteId).eq('status', 'success');
    if (unsent) return null;
    const paceTarget = await paceAlertsFor({ id: w.athleteId, is_academy: a.is_academy }, supabase as unknown as Parameters<typeof paceAlertsFor>[1]);
    const rows = (sent ?? []) as Array<{ workout_date: string; workout_key: string | null; workout_data: unknown }>;
    const profile = (a.groups?.pace_profile || {}) as StoredPaceProfile;
    const same = (now: unknown, was: unknown) => bodyRev(now) === bodyRev(withoutAccountMark(was));
    const all = toSend.every(x => rows.some(r => String(r.workout_date).slice(0, 10) === addDaysToDateStr(w.weekStart, x.dayOfWeek)
      && (r.workout_key || null) === (x.workoutKey || null)
      && isWhatWasSent(text => convertToGarminWorkout(x, profile, { paceTarget, text, note: true }), r.workout_data, same)));
    return all ? 'sent' : null;
  } catch {
    return null;
  }
}

/** Days of a week from `today` on: a session already past is history, not a plan. */
export function daysFrom(weekStart: string, today: string): number[] {
  return [0, 1, 2, 3, 4, 5, 6].filter(d => addDaysToDateStr(weekStart, d) >= today);
}

/**
 * A pace update reaching the plan: every stored week from `fromWeek` on, each session at
 * the `target` update (idempotent, coach-tools.ts `applyPaceAdjust`), and the sessions
 * already on the watch sent again so the watch has the new paces too.
 *
 * One week failing does not stop the others. What is left is in `unfinished`, and a second
 * call finishes it: a week that was not saved is priced then, and the days that were saved
 * and did not reach the watch come back as `owed` (their delivery no longer says 'success').
 */
export async function reresolveFuturePlans(supabase: Db, input: {
  athleteId: string;
  fromWeek: string;
  thresholdSec: number;
  target: PaceAdjust;
  today?: string;
  cleanDayOnce?: boolean;
  owed?: OwedDays[];
  /** Before a week that sends to the watch is written: the days it is about to owe. */
  onSend?: (week: OwedDays) => Promise<void>;
}): Promise<{ weeks: string[]; sent: number; /** Days with a workout that did not go, for one of the day was run; `asIsSent`: of those, the ones where another did. Only these are in `sent`. */ asIs?: string[]; asIsSent?: string[]; failed: number; unfinished: UnfinishedWeek[] }> {
  const today = input.today ?? israelToday();
  const owed = new Map((input.owed ?? []).map(o => [o.weekStart, o.days]));
  const { data, error } = await supabase
    .from('weekly_plans')
    .select('id, week_start_date, parsed_workouts, status, created_at')
    .eq('coach_id', COACH_ID)
    .eq('athlete_id', input.athleteId)
    .gte('week_start_date', [input.fromWeek, ...owed.keys()].sort()[0])
    .order('created_at', { ascending: false });
  if (error) throw error;
  const newest = new Map<string, any>();
  for (const r of (data || []) as any[]) {
    const w = String(r.week_start_date).slice(0, 10);
    // A race written by hand is not re-priced, and must not be written over the academy week.
    if (!newest.has(w) && !isManualPlan(r)) newest.set(w, r);
  }
  const weeks: string[] = [];
  const unfinished: UnfinishedWeek[] = [];
  const asIs: string[] = [];
  const asIsSent: string[] = [];
  let sent = 0, reached = 0, watchFailed = 0;
  for (const [weekStart, row] of newest) {
    const again = (owed.get(weekStart) ?? []).filter(d => addDaysToDateStr(weekStart, d) >= today);
    // A week before the update takes effect is here only for the days it owes the watch.
    if (weekStart < input.fromWeek && !again.length) continue;
    const workouts = ((row.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts) ?? [];
    if (!workouts.length) continue;
    const next = weekStart < input.fromWeek ? workouts : workouts.map(w => applyPaceAdjust(w, input.thresholdSec, input.target));
    // Saved when any marker moved; sent again only where a pace actually changed (an easy
    // run under a reps update keeps its paces and just records the update it is at).
    const moved = next.some((w, i) => w !== workouts[i]);
    if (!moved && !again.length) continue;
    const changedDays = next
      .filter((w, i) => JSON.stringify(w.steps) !== JSON.stringify(workouts[i].steps))
      .map(w => w.dayOfWeek);
    // Only what is already on the watch goes again; a draft week stays a draft.
    let pushDays = again;
    try {
      const { data: deliveries, error: unread } = await supabase
        .from('workout_deliveries')
        .select('workout_date, status')
        .eq('plan_id', row.id)
        .eq('athlete_id', input.athleteId);
      if (unread) throw unread;
      const onWatch = new Set(((deliveries || []) as any[]).filter(d => d.status === 'success').map(d => String(d.workout_date).slice(0, 10)));
      pushDays = [...new Set([...again, ...changedDays.filter(d => {
        const date = addDaysToDateStr(weekStart, d);
        return date >= today && onWatch.has(date);
      })])];
      // A week the coach took back keeps its deliveries, and stays off the phone and the watch: new paces, still a draft.
      // Not every draft is one (a sent week edited on the web is a draft too); not known which = nothing is sent.
      if (pushDays.length && row.status === 'draft') {
        const { given, unread: unknown } = await splitGivenPlans(supabase, [{ ...row, athlete_id: input.athleteId }]);
        if (unknown.length) throw new PlanNotRead();
        if (!given.length) pushDays = [];
      }
      if (!moved && !pushDays.length) continue;
      if (pushDays.length) await input.onSend?.({ weekStart, days: pushDays });
      // New paces for a week somebody already wrote: no one is entering a workout here.
      // A day that somebody changed since it was read has no new paces yet: the week is left for the next call.
      const res = await writeWeek(supabase, { athleteId: input.athleteId, weekStart, workouts: next, from: workouts, pushDays, enteredBy: null }, { cleanDayOnce: input.cleanDayOnce, ifChanged: 'stopAny', onWatchFailed: () => { watchFailed += 1; } });
      weeks.push(weekStart);
      const held = res.code === RAN_UNCLEAR ? res.days ?? [] : [];
      const left = res.unclearDays ?? held;
      asIs.push(...held);
      asIsSent.push(...held.filter(d => !left.includes(d)));
      if (res.status === 'sent') { sent += pushDays.filter(d => !left.includes(addDaysToDateStr(weekStart, d))).length; reached += 1; }
      if (res.status === 'failed') unfinished.push({ weekStart, days: pushDays, stage: res.stage ?? 'save', ...(res.detail ? { detail: res.detail } : {}) });
    } catch (err) {
      console.error('pace update week failed:', weekStart, errorCode(err));
      unfinished.push({ weekStart, days: pushDays, stage: 'save' });
    }
  }
  // One alert for the update, however many weeks it moved.
  await alertAcademyWatchFailed({ about: input.athleteId, failed: watchFailed, total: watchFailed + reached });
  return { weeks: weeks.sort(), sent, ...(asIs.length ? { asIs: asIs.sort() } : {}), ...(asIsSent.length ? { asIsSent } : {}), failed: unfinished.length, unfinished };
}

/** Workouts per week for these trainees over these weeks (the newest row of each their coach planned). Throws when
 *  they were not read: no workouts is an answer. A week that was taken back counts as none (B-04). `versions`, filled when given: which week each is now, '' for none. */
export async function weekCounts(supabase: Db, athleteIds: string[], weeks: string[], versions?: Record<string, Record<string, string>>): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = Object.fromEntries(athleteIds.map(id => [id, {}]));
  if (!athleteIds.length || !weeks.length) return out;
  const { data, error } = await readAllRows<GivenPlanRow>((from, to) => supabase
    .from('weekly_plans')
    .select('id, athlete_id, week_start_date, status, parsed_workouts, created_at')
    .eq('coach_id', COACH_ID)
    .in('athlete_id', athleteIds)
    .in('week_start_date', weeks)
    .order('created_at', { ascending: false }).order('id').range(from, to));
  if (error && !isSchemaMissing(error)) throw error;
  if (versions) for (const id of athleteIds) versions[id] = Object.fromEntries(weeks.map(w => [w, '']));
  const back = await takenBackIds(supabase, ((data || []) as GivenPlanRow[]).filter(r => r.status === 'draft' && !isManualPlan(r)));
  const seen = new Set<string>();
  for (const r of (data || []) as any[]) {
    const w = String(r.week_start_date).slice(0, 10);
    const key = `${r.athlete_id}:${w}`;
    if (seen.has(key) || isManualPlan(r) || back.has(r.id)) continue;
    seen.add(key);
    const workouts = (r.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts ?? [];
    if (out[r.athlete_id]) out[r.athlete_id][w] = workouts.length;
    if (versions?.[r.athlete_id]) versions[r.athlete_id][w] = weekVersionOf(workouts);
  }
  return out;
}

// ── The trainee's card ────────────────────────────────────────────────────────────────

/** The card shows from the update until two weeks after it took effect. */
export const CARD_WEEKS = 2;

/**
 * "<coach> עדכן את הקצבים שלך" for the trainee's academy home, or null: the newest pace
 * update made against their current test, while it is fresh. Never throws — the home must
 * load without 141.
 */
export async function loadPaceUpdateCard(supabase: Db, athleteId: string, today = israelToday()): Promise<{
  card: PaceUpdateCard | null;
  adjust: PaceAdjust;
  fromWeek: string | null;
}> {
  const none = { card: null, adjust: {}, fromWeek: null };
  try {
    const [basis, decided] = await Promise.all([loadTestBasis(supabase, [athleteId]), loadDecisions(supabase, [athleteId])]);
    const b = basis[athleteId];
    if (!b || !decided.stored) return none;
    const now = activeAdjust(decided.rows, b.testDate);
    if (!now.last || !now.fromWeek) return none;
    const adjust = adjustInWeek(decided.rows, b.testDate, planWeekStartOf(today));
    const { data } = await supabase
      .from(DECISIONS_TABLE)
      .select('evidence, created_at, week_start, coach:athletes!coach_id(name)')
      .eq('athlete_id', athleteId)
      .eq('kind', 'pace')
      .in('action', ['apply', 'half'])
      .eq('basis_test_date', b.testDate)
      .order('created_at', { ascending: false })
      .limit(1);
    const row = (data || [])[0] as any;
    const until = addDaysToDateStr(now.fromWeek, 7 * CARD_WEEKS);
    if (!row || today >= until) return { card: null, adjust, fromWeek: now.fromWeek };
    // Written weeks still wait for their new paces: the card comes when they have them.
    if (row.evidence?.work && !row.evidence.work.told) return { card: null, adjust, fromWeek: now.fromWeek };
    const ev = (row.evidence ?? {}) as { direction?: string; moved?: number; of?: number; kinds?: Array<{ kind: string; fromSec: number; toSec: number }> };
    const kinds = (ev.kinds ?? [])
      .filter(k => ['reps', 'tempo', 'easy'].includes(k.kind) && k.fromSec > 0 && k.toSec > 0 && k.fromSec !== k.toSec)
      .map(k => ({ kind: k.kind as 'reps' | 'tempo' | 'easy', fromSec: Math.round(k.fromSec), toSec: Math.round(k.toSec) }));
    if (!kinds.length) return { card: null, adjust, fromWeek: now.fromWeek };
    return {
      card: {
        coachName: (Array.isArray(row.coach) ? row.coach[0]?.name : row.coach?.name) ?? null,
        createdAt: String(row.created_at),
        fromWeek: String(row.week_start).slice(0, 10),
        direction: ev.direction === 'slower' ? 'slower' : 'faster',
        moved: Number(ev.moved) || 0,
        of: Number(ev.of) || 0,
        kinds,
      },
      adjust,
      fromWeek: now.fromWeek,
    };
  } catch (err) {
    console.error('pace update card failed:', errorCode(err));
    return none;
  }
}

/**
 * The pace update in force for each trainee in the plan week `weekStart` — what the book's
 * day flow resolves with. `{}` before the week the update applies from, without migration
 * 139, or on any failed read: the book then resolves exactly as it always has. `orThrow`: for a caller that sends by
 * them, or says that they were not read.
 */
export async function loadPaceAdjusts(supabase: Db, athleteIds: string[], weekStart: string, opts: { orThrow?: boolean } = {}): Promise<Record<string, PaceAdjust>> {
  const out: Record<string, PaceAdjust> = Object.fromEntries(athleteIds.map(id => [id, {}]));
  if (!athleteIds.length) return out;
  try {
    const [basis, decided] = await Promise.all([loadTestBasis(supabase, athleteIds, opts), loadDecisions(supabase, athleteIds, opts)]);
    if (!decided.stored || !decided.rows.length) return out;
    for (const id of athleteIds) {
      out[id] = adjustInWeek(decided.rows.filter(d => d.athleteId === id), basis[id]?.testDate ?? null, weekStart);
    }
  } catch (err) {
    if (opts.orThrow) throw err;
    console.error('pace adjusts read failed (resolving without them):', errorCode(err));
  }
  return out;
}
