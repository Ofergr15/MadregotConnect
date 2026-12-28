import { DAY_REPORT_BACK, dayReportOf, DID_NOT_RUN, NOT_DAY_REPORT_OR } from '@/lib/feedback/day-report';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { HIDDEN_NAME, OPEN, waitingView } from '@/lib/admin/not-let-in';
import { coachReplyName } from '@/lib/feedback/coach-reply-name';
import { readersShownTo } from '@/lib/chat-receipts';
import { painAnswerEyes } from '@/lib/feedback/pain-answer-readers';
import {
  claimPainAlert, dropPainAlert, feedbackAlertId, owePainAlert, painAlertId, waitForPainAlert, type PainAlertClaim, type PainTo,
} from '@/lib/feedback/pain-alert-ledger';
import { sendFeedbackAlerts } from '@/lib/feedback/feedback-alerts';
import { dropHardAskRecords, forgetTakenBack, hardAskAlertOn, newRest, saysOf } from '@/lib/feedback/hard-ask-alert';
import { feedbackWithoutPain } from '@/lib/feedback/pain-view';
import { inScope, staffScopeSince } from '@/lib/academy/staff-scope';
import { openFrom } from '@/lib/academy/coach-cover';
import { feedbackSinceCover } from '@/lib/feedback/cover-view';
import { requireCallerForAthlete, requireStaffCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { parseFeedbackInput } from '@/lib/feedback-scales';
import { UUID_RE } from '@/lib/activities/activity-id';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

/** A `workout_feedback` row as baseCols() reads it, with the athlete embed. */
interface FeedbackDbRow {
  id: string;
  athlete_id: string;
  garmin_activity_id: number | null;
  difficulty?: unknown;
  feel?: unknown;
  pain?: boolean | null;
  pain_detail?: unknown;
  wants_feedback?: boolean | null;
  comment?: string | null;
  coach_reply?: string | null;
  coach_reply_at?: string | null;
  created_at?: string | null;
  athletes?: { name?: string | null; avatar_url?: string | null; approved?: boolean | null; groups?: { name?: string | null } | null } | null;
}

/** The coach's list holds this many answers about runs. Also the most ids that fit one request's address. */
const LIST_ROWS = 300;
const listParts = <T,>(rows: T[]): T[][] => Array.from({ length: Math.ceil(rows.length / LIST_ROWS) }, (_, i) => rows.slice(i * LIST_ROWS, (i + 1) * LIST_ROWS));

interface ActiveAthleteDbRow {
  id: string;
  name?: string | null;
  avatar_url?: string | null;
  approved?: boolean | null;
  groups?: { name?: string | null } | null;
}

interface FeedbackActivityDbRow {
  /** Only on the recent-runs read. */
  athlete_id: string;
  garmin_activity_id: number;
  activity_name?: string | null;
  activity_type?: string | null;
  distance?: number | null;
  start_time?: string | null;
}

export const dynamic = 'force-dynamic';
// Shorter than PAIN_ALERT_LEASE_MS: a request that took the pain alert is dead before another may take it over.
export const maxDuration = 60;

const FeedbackBody = z.looseObject({ athleteId: z.string().optional(), activityId: z.union([z.string(), z.number()]).nullish() });

const VS_PLAN: unknown[] = ['easier', 'as_planned', 'harder', 'unfinished'];

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * How the caller named the run: the app's run page sends the row's own id, everything else the
 * number in garmin_activity_id. An answer is always stored under the number, so both names end in
 * one answer. Every run has one: a Strava run its Strava id below zero, a manual or Apple Health
 * run a made-up one.
 */
const runNamed = (activityId: string | number) => (typeof activityId === 'string' && UUID_RE.test(activityId)
  ? { column: 'id', value: activityId, number: null }
  : { column: 'garmin_activity_id', value: Number(activityId), number: Number(activityId) });

/**
 * The Strava id a number below zero stands for. When Garmin completes a Strava run the row keeps its id and
 * its strava_activity_id, and only this number changes: a link sent before that still has to find the run.
 */
const stravaIdOf = (number: number | null) => (number != null && number < 0 ? -number : null);

/**
 * The number this Garmin run had while only Strava had it, or null. Asked only when nothing is saved under
 * the number it has now: an answer given before Garmin completed the run stays under the old one.
 */
async function numberBeforeGarmin(supabase: SupabaseServer, athleteId: string, runId: string, number: number | null): Promise<number | null> {
  if (number == null || number <= 0) return null;
  const { data, error } = await supabase.from('athlete_activities').select('strava_activity_id')
    .eq('athlete_id', athleteId).eq('id', runId).maybeSingle();
  if (error && !isMissingColumn(error)) throw error;
  const stravaId = Number((data as { strava_activity_id?: number | null } | null)?.strava_activity_id);
  return stravaId > 0 ? -stravaId : null;
}

interface ThreadMessage {
  id: string;
  body: string;
  createdAt: string;
  isMine: boolean;
  senderName: string | null;
  senderAvatarUrl: string | null;
  /** From someone other than the feedback's runner: a coach's answer (lib/feedback/waiting.ts). */
  fromStaff?: boolean;
}

/**
 * The reply threads for a whole page of feedback rows, in two queries.
 *
 * `FeedbackThread` is embedded in every card on the coach's triage list, and it
 * used to fetch its own thread from /api/workout-feedback/[id]/messages — so a
 * 30-day list of 200 rows opened 200 requests, each re-verifying the session,
 * re-reading the feedback row and re-resolving the caller before it got to the
 * messages. Same bytes on the wire either way; the cost was entirely in the
 * per-row round trips.
 *
 * Shaped to match that endpoint's `messages` field exactly, so the component
 * renders a seeded thread and a fetched one identically.
 */
async function threadsForFeedback(
  supabase: SupabaseServer,
  feedbackIds: string[],
  viewerAthleteId: string | null,
  /** Whose feedback each row is — a message from anyone else is a coach's answer. */
  ownerOf: Map<string, string> = new Map(),
): Promise<Map<string, ThreadMessage[]>> {
  const byFeedback = new Map<string, ThreadMessage[]>();
  if (feedbackIds.length === 0) return byFeedback;

  const read = () => supabase
    .from('workout_feedback_messages')
    .select('id, feedback_id, sender_athlete_id, body, created_at')
    .in('feedback_id', feedbackIds)
    .order('created_at', { ascending: true });
  let { data: rows, error } = await read();
  // Not read is not "no replies": a runner who was answered would wait again on the coach's list. Asked once more,
  // then the list is a failure, like its other reads.
  if (error && !isMissingTable(error)) ({ data: rows, error } = await read());
  if (error && !isMissingTable(error)) throw error;
  // A database without migration 063 has no thread table — the per-row endpoint
  // treats that as "no messages" too, so the list stays usable either way.
  if (error || !rows?.length) return byFeedback;

  const messageRows = rows as Array<{
    id: string; feedback_id: string; sender_athlete_id: string; body: string; created_at: string;
  }>;

  const senderIds = Array.from(new Set(messageRows.map((r) => r.sender_athlete_id)));
  const { data: senderRows } = await supabase
    .from('athletes')
    .select('id, name, avatar_url')
    .in('id', senderIds);
  const senderById = new Map(
    ((senderRows || []) as Array<{ id: string; name: string; avatar_url: string | null }>)
      .map((s) => [s.id, s]),
  );

  for (const r of messageRows) {
    const sender = senderById.get(r.sender_athlete_id);
    const list = byFeedback.get(r.feedback_id);
    const message: ThreadMessage = {
      id: r.id,
      body: r.body,
      createdAt: r.created_at,
      // The viewer here is staff, so "mine" means a reply they sent — except on
      // their own feedback row, where they're the athlete side. Either way it's
      // the same comparison, and `athleteId` is null for a staff account with no
      // `athletes` row, which owns no messages at all.
      isMine: !!viewerAthleteId && r.sender_athlete_id === viewerAthleteId,
      senderName: sender?.name || null,
      senderAvatarUrl: sender?.avatar_url || null,
      fromStaff: ownerOf.has(r.feedback_id) ? r.sender_athlete_id !== ownerOf.get(r.feedback_id) : undefined,
    };
    if (list) list.push(message);
    else byFeedback.set(r.feedback_id, [message]);
  }
  return byFeedback;
}

/**
 * Mark the threads the viewer just loaded as caught-up, the way the per-row
 * endpoint's GET did on the way out — one statement per side instead of one per
 * card. An athlete replying on their own row reads the athlete side of it, so
 * the caller's own rows are stamped separately.
 *
 * Nothing reads these columns yet (there's no unread badge), but they're the
 * record of who has seen what, so a faster list shouldn't stop keeping it.
 * Best-effort: a failed stamp must not hide feedback that loaded fine.
 */
async function markThreadsRead(
  supabase: SupabaseServer,
  rows: Array<{ id: string; athlete_id: string }>,
  viewerAthleteId: string | null,
): Promise<void> {
  if (rows.length === 0) return;
  const now = new Date().toISOString();
  const mine = viewerAthleteId
    ? rows.filter((r) => r.athlete_id === viewerAthleteId).map((r) => r.id)
    : [];
  const mineSet = new Set(mine);
  const asCoach = rows.filter((r) => !mineSet.has(r.id)).map((r) => r.id);
  try {
    await Promise.all([
      mine.length
        ? supabase.from('workout_feedback').update({ athlete_last_read_at: now }).in('id', mine)
        : null,
      asCoach.length
        ? supabase.from('workout_feedback').update({ coach_last_read_at: now }).in('id', asCoach)
        : null,
    ]);
  } catch { /* best-effort */ }
}

// GET /api/workout-feedback?athleteId=…&activityId=…
//   -> the watch Self-Evaluation for the activity (to pre-fill / adapt the form)
//      plus any feedback already submitted.
// GET /api/workout-feedback?list=1[&days=N]
//   -> admin view: recent workout feedback across ALL athletes, newest first,
//      joined to athlete (name/avatar/squad) and the activity it's about.
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    const activityId = searchParams.get('activityId');

    if (searchParams.get('list')) {
      // Club-wide triage list: every athlete's pain reports and comments.
      const { denied: deniedList, caller } = await requireStaffCaller(request);
      if (deniedList) return deniedList;

      const supabase = createServerClient();
      const days = Math.min(Math.max(Number(searchParams.get('days')) || 30, 1), 180);
      const since = new Date(Date.now() - days * 86400_000).toISOString();

      // Prefer the reply-aware select; fall back if migration 036 isn't applied.
      const REPLY_COLS = 'coach_reply, coach_reply_at, coach_reply_by, ';
      const baseCols = (extra: string) =>
        `id, athlete_id, garmin_activity_id, difficulty, feel, pain, pain_detail, wants_feedback, comment, ${extra}created_at, athletes(name, avatar_url, approved, group_id, groups!group_id(name))`;
      // The reports and the active roster in one wave — the roster is needed only
      // for the "who hasn't given feedback yet" list further down and has no
      // reason to wait for the reports. This route ran five round trips strictly
      // in series, and at ~350ms of Supabase latency each that was most of its
      // 1.6s regardless of how little data any one of them returned.
      // An academy coach reads their own trainees' feedback, not the club's (launch BL9 / N8c). Known first, so
      // the newest 300 are theirs: cut from the whole club's, the club's could push all of theirs out.
      // `from`: those the caller only covers for another coach, from the first day of it (lib/academy/coach-cover.ts).
      const { scope, from: coverFrom, to: coverTo } = await staffScopeSince(supabase, caller, { orThrow: true });
      const answers = (extra: string) => {
        const q = supabase.from('workout_feedback').select(baseCols(extra)).gte('created_at', since);
        return scope ? q.in('athlete_id', [...scope]) : q;
      };
      let cols = REPLY_COLS;
      const newest = (extra: string) => { cols = extra; return answers(extra).order('created_at', { ascending: false }).limit(LIST_ROWS); };
      const [feedbackRes, activeRes] = await Promise.all([
        newest(REPLY_COLS).then((res) => (res.error
          && ((res.error as { code?: string }).code === '42703' || /coach_reply/.test(res.error.message || ''))
          // Fall back if migration 036 isn't applied.
          ? newest('')
          : res)),
        supabase
          .from('athletes')
          .select('id, name, avatar_url, approved, group_id, groups!group_id(name)')
          .eq('status', 'active'),
      ]);
      if (feedbackRes.error) throw feedbackRes.error;
      if (activeRes.error) throw activeRes.error;
      let read = feedbackRes.data as unknown as FeedbackDbRow[] | null;
      // The list is full, and "I did not run today" (lib/feedback/day-report) took places in it: read apart. The newest answers but these,
      // as many as the list holds, and every day report from the same days. With none of them there, one read, as always.
      if (read && read.length >= LIST_ROWS && read.some((r) => dayReportOf({ run: r.garmin_activity_id, comment: r.comment }))) {
        const rest = await answers(cols).or(NOT_DAY_REPORT_OR).order('created_at', { ascending: false }).limit(LIST_ROWS);
        if (rest.error) throw rest.error;
        const others = (rest.data || []) as unknown as FeedbackDbRow[];
        const oldest = others.length < LIST_ROWS ? since : others[others.length - 1].created_at ?? since;
        const dayReports = await fetchAllRows<FeedbackDbRow>((from, to) => answers(cols).gte('created_at', oldest)
          .is('garmin_activity_id', null).in('comment', [DID_NOT_RUN, DAY_REPORT_BACK]).order('created_at', { ascending: false }).order('id').range(from, to) as never);
        read = [...others, ...dayReports].sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''));
      }
      const data = inScope(read, scope, r => r.athlete_id);
      // The list is full, so there may be older answers that are not in it: the runs they are about, for "who has not answered" and to say so.
      type AnswerKey = Pick<FeedbackDbRow, 'athlete_id' | 'garmin_activity_id'>;
      const answeredRuns = () => fetchAllRows<AnswerKey>((from, to) => {
        const q = supabase.from('workout_feedback').select('id, athlete_id, garmin_activity_id').gte('created_at', since);
        return (scope ? q.in('athlete_id', [...scope]) : q).order('id').range(from, to) as never;
      });
      const full = (feedbackRes.data?.length ?? 0) >= LIST_ROWS;
      const activeAthletes = inScope(activeRes.data as unknown as ActiveAthleteDbRow[] | null, scope, a => a.id);

      // Whoever was never let in keeps their row, with no name or picture, for whoever may not see them.
      const view = (data || []).some((r) => r.athletes?.approved === false) || (activeAthletes || []).some((a) => a.approved === false)
        ? await waitingView(supabase, caller) : OPEN;
      const face = (id: string, name: string | null | undefined, avatarUrl: string | null | undefined) => (view(id) === 'open'
        ? { name: name || '', avatarUrl: avatarUrl || null } : { name: HIDDEN_NAME, avatarUrl: null });

      // Attach the activity each feedback is about (name/type/distance/time).
      const actIds = Array.from(
        new Set((data || []).map(r => r.garmin_activity_id).filter(Boolean)),
      );
      const feedbackRows = (data || []) as unknown as Array<{ id: string; athlete_id: string }>;

      // Wave two: the activities the reports are about, every card's reply
      // thread, and the recent runs the "missing" list is derived from. All three
      // need only wave one, and none needs the others.
      // Pain is narrower than the list: a club coach's list is the whole club, academy trainees
      // included, and their pain is their own coaches' (lib/feedback/pain staffMaySeePain).
      const recentRuns = () => fetchAllRows<FeedbackActivityDbRow>((from, to) => supabase
        .from('athlete_activities')
        .select('id, athlete_id, garmin_activity_id, activity_name, activity_type, distance, start_time')
        .in('athlete_id', (activeAthletes || []).map(a => a.id))
        .gt('distance', 0)
        .gte('start_time', since)
        .order('start_time', { ascending: false })
        .order('id')
        .range(from, to) as never);
      const [sees, actsRes, threads, recentActs, everyAnswer] = await Promise.all([
        painAnswerEyes(supabase, caller, feedbackRows.map((r) => r.athlete_id), { cover: true }),
        actIds.length > 0
          ? supabase
            .from('athlete_activities')
            .select('garmin_activity_id, activity_name, activity_type, distance, start_time')
            .in('garmin_activity_id', actIds)
          : Promise.resolve({ data: [] as FeedbackActivityDbRow[] }),
        // Every card's reply thread, in two queries rather than one request per
        // card. `threadsForFeedback` explains what this replaces.
        Promise.all(listParts(feedbackRows).map((part) => threadsForFeedback(supabase, part.map((r) => r.id), caller.athleteId, new Map(part.map((r) => [r.id, r.athlete_id])))))
          .then((all) => new Map(all.flatMap((m) => [...m]))),
        // Paged: up to 180 days of the whole club is far past the 1000-row cap, and the
        // newest-first cut dropped the OLDER runs — exactly the ones a "missing feedback"
        // list is about. Not read is a failed answer, after one more try: the apps say
        // "everybody answered" for an empty list, and know a failure only by the status.
        recentRuns().catch(recentRuns),
        full ? answeredRuns().catch(answeredRuns) : null,
      ]);

      const actMap = new Map<number, FeedbackActivityDbRow>();
      ((actsRes.data || []) as FeedbackActivityDbRow[]).forEach(a => actMap.set(a.garmin_activity_id, a));

      const items = (data || []).flatMap(r => {
        const act = r.garmin_activity_id ? actMap.get(r.garmin_activity_id) : null;
        const day = dayReportOf({ run: r.garmin_activity_id, comment: r.comment });
        const item = feedbackSinceCover({
          id: r.id,
          messages: (threads.get(r.id) || []).map((m) => (m.fromStaff || view(r.athlete_id) === 'open' ? m : { ...m, senderName: HIDDEN_NAME, senderAvatarUrl: null })),
          athleteId: r.athlete_id,
          ...face(r.athlete_id, r.athletes?.name, r.athletes?.avatar_url),
          squad: r.athletes?.groups?.name || null,
          activityId: r.garmin_activity_id,
          activityName: act?.activity_name || null,
          activityType: act?.activity_type || null,
          distance: act?.distance ?? null,
          startTime: act?.start_time || null,
          difficulty: r.difficulty,
          feel: r.feel,
          pain: r.pain,
          painDetail: r.pain_detail,
          wantsFeedback: r.wants_feedback,
          comment: r.comment,
          // "I did not run today", or that it was taken back (lib/feedback/day-report): there is nothing to answer.
          ...(day ? { dayReport: day } : {}),
          coachReply: r.coach_reply ?? null,
          coachReplyAt: r.coach_reply_at ?? null,
          createdAt: r.created_at,
          ...(coverTo.has(r.athlete_id) ? { coverTo: coverTo.get(r.athlete_id) } : {}),
        }, coverFrom.get(r.athlete_id));
        if (!item) return [];
        // "View as": the runner of this row is the viewed person, and the answers to them are theirs.
        if (viewingOwnOf(caller, r.athlete_id)) Object.assign(item, { messages: [], coachReply: null, coachReplyAt: null });
        return [sees(r.athlete_id, r.created_at) ? item : feedbackWithoutPain(item)];
      });

      // Missing: for each active athlete, is their MOST RECENT workout in this
      // window still without feedback? (Not every gap — an athlete who's
      // never used the feature would otherwise flood this with dozens of old
      // rows; the coach only needs to know who to nudge *right now*.)
      const feedbackKey = (athleteId: string, activityId: number | null) => `${athleteId}:${activityId}`;
      const coveredKeys = new Set(
        [...(data || []), ...(everyAnswer ?? [])].map(r => feedbackKey(r.athlete_id, r.garmin_activity_id)),
      );
      const latestByAthlete = new Map<string, FeedbackActivityDbRow>();
      for (const act of recentActs) {
        if (!latestByAthlete.has(act.athlete_id)) latestByAthlete.set(act.athlete_id, act);
      }
      const missing = (activeAthletes || [])
        .map(a => {
          const act = latestByAthlete.get(a.id);
          // Nor a run from before the caller began to cover: whether it was answered is of that time.
          if (act && !openFrom(coverFrom.get(a.id), act.start_time)) return null;
          if (!act || coveredKeys.has(feedbackKey(a.id, act.garmin_activity_id))) return null;
          return {
            athleteId: a.id,
            name: a.name,
            avatarUrl: a.avatar_url || null,
            ...(view(a.id) === 'open' ? {} : { name: HIDDEN_NAME, avatarUrl: null }),
            squad: a.groups?.name || null,
            activityId: act.garmin_activity_id,
            activityName: act.activity_name || null,
            activityType: act.activity_type || null,
            distance: act.distance ?? null,
            startTime: act.start_time || null,
            ...(coverTo.has(a.id) ? { coverTo: coverTo.get(a.id) } : {}),
          };
        })
        .filter((m): m is NonNullable<typeof m> => m !== null)
        .sort((a, b) => (b.startTime || '').localeCompare(a.startTime || ''));

      // Not while an admin views the app as this coach (lib/auth/view-as.ts).
      const shown = new Set(items.map((i) => i.id));
      if (!caller.viewingAsBy) await Promise.all(listParts(feedbackRows.filter((r) => shown.has(r.id))).map((part) => markThreadsRead(supabase, part, caller.athleteId)));

      return NextResponse.json({
        items,
        missing,
        // Older answers from these days are not in `items`, and `counts` are of the ones that are.
        ...(everyAnswer && everyAnswer.length > (data || []).length ? { truncated: true } : {}),
        counts: {
          total: items.length,
          pain: items.filter((i) => i.pain === true).length,
          // Some of the list is out of this caller's pain scope: `pain` is not the list's whole count.
          ...(items.some((i) => 'painHidden' in i) ? { painHidden: true } : {}),
          wantsFeedback: items.filter((i) => i.wantsFeedback === true).length,
          withComment: items.filter((i) => !!i.comment && !('dayReport' in i)).length,
          missing: missing.length,
        },
      });
    }

    if (!athleteId || !activityId) {
      return NextResponse.json({ error: 'athleteId and activityId required' }, { status: 400 });
    }

    const { denied, caller: readCaller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();

    // Staff reading someone else's form: the same scope as the list above — an academy
    // coach sees their own trainees' pain details and comments, not the club's (BL9 / N8c).
    let coverFrom: number | null = null;
    if (readCaller.athleteId !== athleteId) {
      const { scope, from } = await staffScopeSince(supabase, readCaller, { orThrow: true });
      coverFrom = from.get(athleteId) ?? null;
      if (scope && !scope.has(athleteId)) {
        return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
      }
    }

    const named = runNamed(activityId);
    const readRun = (column: string, value: string | number) => supabase
      .from('athlete_activities')
      // `id` (the internal uuid) so the form can ask /api/plan-execution for this
      // run's grade — everything the athlete sees here is keyed by the GARMIN id,
      // which that endpoint doesn't know.
      .select('id, garmin_activity_id, activity_name, activity_type, distance, start_time, perceived_rpe, perceived_feel')
      .eq('athlete_id', athleteId)
      .eq(column, value)
      .maybeSingle();
    let { data: run, error: runError } = await readRun(named.column, named.value);
    const stravaId = stravaIdOf(named.number);
    if (!run && !runError && stravaId) ({ data: run, error: runError } = await readRun('strava_activity_id', stravaId));
    // Named by its row id, the saved answer is found only through this read: an empty form would hide it.
    if (runError && named.number == null) {
      console.error('workout-feedback: reading the run failed', errorCode(runError));
      return NextResponse.json({ error: 'could not read the run, try again' }, { status: 500 });
    }
    const { garmin_activity_id: runNumber = null, ...activity } = run ?? {};
    const answerKey = runNumber ?? named.number;

    // The answer under one number, and when it was given. No time (the older select below): only the staff rule says yes.
    const readAnswer = async (key: number): Promise<{ row: Record<string, unknown> | null; at: string | null }> => {
      const withReply = await supabase
        .from('workout_feedback')
        .select('id, difficulty, feel, pain, pain_detail, wants_feedback, comment, coach_reply, coach_reply_at, coach_reply_by, reply_seen_at, created_at')
        .eq('athlete_id', athleteId)
        .eq('garmin_activity_id', key)
        .maybeSingle();
      if (withReply.data) {
        // The coach's name, never the address the row is signed with.
        const { coach_reply_by, created_at, ...row } = withReply.data as Record<string, unknown>;
        // When the runner opened the coach's answer: theirs to show or not.
        if (row.reply_seen_at && readCaller.athleteId !== athleteId
          && !(await readersShownTo(supabase, readCaller.athleteId, [athleteId])).has(athleteId)) delete row.reply_seen_at;
        return {
          row: { ...row, coach_reply_name: await coachReplyName(supabase, { coach_reply: row.coach_reply, coach_reply_by }) },
          at: (created_at as string | null) ?? null,
        };
      }
      if (!withReply.error) return { row: null, at: null };
      // Not read is not "nothing saved": the form would open empty, and saving it would replace the answer.
      if (!isMissingColumn(withReply.error)) throw withReply.error;
      // Without the reply columns, so a pre-migration DB still returns the athlete's own feedback.
      const retry = await supabase
        .from('workout_feedback')
        .select('id, difficulty, feel, pain, pain_detail, wants_feedback, comment')
        .eq('athlete_id', athleteId)
        .eq('garmin_activity_id', key)
        .maybeSingle();
      if (retry.error) throw retry.error;
      return { row: (retry.data as Record<string, unknown>) || null, at: null };
    };
    let answered = answerKey != null ? await readAnswer(answerKey) : { row: null, at: null };
    if (!answered.row && run) {
      const older = await numberBeforeGarmin(supabase, athleteId, run.id, answerKey);
      if (older != null) answered = await readAnswer(older);
    }
    let existing = answered.row;
    const givenAt = answered.at;
    // From before the caller began to cover for the runner's coach: as if it were not there. `coverFrom` says from when they read.
    if (!openFrom(coverFrom, givenAt)) existing = null;
    const watchShown = openFrom(coverFrom, run?.start_time);
    // The same pain scope as the list, for staff reading one answer.
    if (existing && !(await painAnswerEyes(supabase, readCaller, [athleteId], { cover: true }))(athleteId, givenAt)) {
      const hadPain = existing.pain === true;
      existing = {
        ...existing, pain: null, pain_detail: null, painHidden: true,
        ...(hadPain ? { comment: null, ...('coach_reply' in existing ? { coach_reply: null, coach_reply_name: null } : {}) } : {}),
      };
    }

    // "View as" the runner: the coach's answer to them is a message to them.
    if (existing && 'coach_reply' in existing && viewingOwnOf(readCaller, athleteId)) {
      existing = { ...existing, coach_reply: null, coach_reply_name: null, coach_reply_at: null, reply_seen_at: null };
    }

    return NextResponse.json({
      activity: run ? activity : null,
      // Watch Self-Evaluation → seed the form; adapt follow-ups off these.
      watchRpe: watchShown ? run?.perceived_rpe ?? null : null,
      watchFeel: watchShown ? run?.perceived_feel ?? null : null,
      existing: existing || null,
      ...(coverFrom === null ? {} : { coverFrom: new Date(coverFrom).toISOString() }),
    });
  } catch (err: unknown) {
    console.error('GET /api/workout-feedback error:', errorCode(err));
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

// POST /api/workout-feedback  { athleteId, activityId, difficulty, feel, pain, painDetail, wantsFeedback }
export async function POST(request: Request) {
  try {
    const bodyResult = await parseJsonBody(request, FeedbackBody);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;
    if (!body || typeof body !== 'object') return NextResponse.json({ error: 'invalid body' }, { status: 400 });
    const { athleteId, activityId, painDetail, comment } = body;
    if (!athleteId) {
      return NextResponse.json({ error: 'athleteId required' }, { status: 400 });
    }
    const parsed = parseFeedbackInput(body);
    if (!parsed.ok) return NextResponse.json({ error: `${parsed.field} out of range` }, { status: 400 });
    const { difficulty, feel, pain, wantsFeedback } = parsed.value;

    // The row is keyed on athlete_id, so without this anyone could file (or
    // overwrite, via the upsert) a pain report in someone else's name.
    const { denied } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const named = activityId ? runNamed(activityId) : null;
    let garminActivityId = named?.number ?? null;
    let runId: string | null = null;
    if (garminActivityId != null && !Number.isSafeInteger(garminActivityId)) {
      return NextResponse.json({ error: 'activityId invalid' }, { status: 400 });
    }

    // …and the run has to be theirs: otherwise a trainee files a feel (or a pain alert to
    // their own coach) about another trainee's activity, under their own name.
    if (named) {
      const readOwned = (column: string, value: string | number) => supabase
        .from('athlete_activities')
        .select('id, garmin_activity_id')
        .eq('athlete_id', athleteId)
        .eq(column, value)
        .limit(1);
      let { data: owned, error: ownErr } = await readOwned(named.column, named.value);
      const stravaId = stravaIdOf(named.number);
      if (!ownErr && !owned?.length && stravaId) {
        ({ data: owned, error: ownErr } = await readOwned('strava_activity_id', stravaId));
        if (isMissingColumn(ownErr)) ownErr = null;
      }
      if (ownErr) throw ownErr;
      garminActivityId = owned?.[0]?.garmin_activity_id ?? garminActivityId;
      runId = owned?.[0]?.id ?? null;
      if (!owned?.length || garminActivityId == null) return NextResponse.json({ error: 'activity not found' }, { status: 404 });
    }

    // What was saved before, so a re-save of the same answer does not alert anyone twice:
    // each flag below fires only when it turns on.
    type Before = { pain?: boolean | null; difficulty?: number | null; wants_feedback?: boolean | null; feel?: number | null; pain_detail?: string | null; comment?: string | null };
    let before: Before | null = null;
    /** Every number a question about this run may be waiting under. */
    let askedUnder = [garminActivityId];
    if (garminActivityId != null) {
      const readSaved = (number: number) => supabase
        .from('workout_feedback')
        .select('pain, difficulty, wants_feedback, feel, pain_detail, comment')
        .eq('athlete_id', athleteId)
        .eq('garmin_activity_id', number)
        .maybeSingle();
      let { data: prev, error: prevErr } = await readSaved(garminActivityId);
      const older = !prev && !prevErr && runId ? await numberBeforeGarmin(supabase, athleteId, runId, garminActivityId) : null;
      if (older != null) {
        askedUnder = [garminActivityId, older];
        ({ data: prev, error: prevErr } = await readSaved(older));
        // That answer goes on as the one answer of this run: its alerts are known by its number.
        if (prev) garminActivityId = older;
      }
      // Night queue #63: a failed read used to read as "nothing saved before", so the upsert below
      // nulled every field this request did not carry and re-fired the pain alert. Refuse instead —
      // the client keeps its answer and retries. (A missing column is the pre-migration DB: as before.)
      if (prevErr && !['42703', 'PGRST204'].includes((prevErr as { code?: string }).code ?? '')) {
        console.error('workout-feedback: reading the previous answer failed', errorCode(prevErr));
        return NextResponse.json({ error: 'could not read the saved answer, try again' }, { status: 500 });
      }
      before = (prev as Before | null) ?? null;
    }

    // A field the request does not carry keeps what was saved: the upsert writes the whole
    // row, so a one-field save (the native app's feel tap sends only `feel`) used to null the
    // difficulty, pain and comment already saved for that run. A field sent as null still clears.
    const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
    const keep = <T,>(k: string, sent: T, prev: T | undefined): T | null => (has(k) || !before ? sent : (prev ?? null));
    const baseRow = {
      athlete_id: athleteId,
      garmin_activity_id: garminActivityId,
      difficulty: keep('difficulty', difficulty, before?.difficulty),
      feel: keep('feel', feel, before?.feel),
      pain: keep('pain', pain, before?.pain),
      pain_detail: keep('painDetail', painDetail || null, before?.pain_detail),
      wants_feedback: keep('wantsFeedback', wantsFeedback ?? null, before?.wants_feedback),
      comment: keep('comment', comment || null, before?.comment),
    };
    // The pain alert is owed from BEFORE the answer is saved (lib/feedback/pain-alert-ledger.ts): a server that
    // failed between the save and the alert used to leave an answer that already said pain, and the retry told nobody.
    // An answer about no run has nothing to be known by, so each save of one is a new answer, as before.
    const painRaised = baseRow.pain === true && before?.pain !== true;
    const alertId = garminActivityId != null ? painAlertId(athleteId, garminActivityId) : null;
    let ledger = alertId != null;
    // "Very hard" and "please answer" are kept the same way behind their switch (lib/feedback/hard-ask-alert.ts).
    const was = saysOf(before);
    const is = saysOf(baseRow);
    let kept = garminActivityId != null && (was.hard || was.ask || is.hard || is.ask) && await hardAskAlertOn(supabase);
    const rest = newRest(was, is);
    if (kept && garminActivityId != null) await forgetTakenBack(supabase, athleteId, garminActivityId, was, is);
    else if (garminActivityId != null && ((was.hard && !is.hard) || (was.ask && !is.ask))) {
      await dropHardAskRecords(supabase, athleteId, garminActivityId, was, is);
    }
    if (alertId && garminActivityId != null && painRaised) {
      ledger = await owePainAlert(supabase, alertId, athleteId, garminActivityId, kept ? rest : undefined);
      kept = kept && ledger;
    } else if (kept && garminActivityId != null && rest.length) {
      kept = await owePainAlert(supabase, feedbackAlertId(athleteId, garminActivityId, rest[0]), athleteId, garminActivityId, rest.slice(1));
    }
    if (alertId && before?.pain === true && baseRow.pain !== true) await dropPainAlert(supabase, alertId);
    // Migration 191: vs-plan, edit stamp, and re-submitting clears a soft withdraw.
    // A database without 191 gets the row without them (42703 → retry), so the PWA
    // keeps working before the paste.
    const vsPlan = VS_PLAN.includes(body?.vsPlan) ? (body.vsPlan as string) : null;
    const with191 = {
      ...baseRow,
      ...(vsPlan ? { vs_plan: vsPlan } : {}),
      ...(before ? { edited_at: new Date().toISOString(), withdrawn_at: null } : {}),
    };
    let { error } = await supabase.from('workout_feedback').upsert(with191, { onConflict: 'athlete_id,garmin_activity_id' });
    if (error && (error as { code?: string }).code === '42703') {
      ({ error } = await supabase.from('workout_feedback').upsert(baseRow, { onConflict: 'athlete_id,garmin_activity_id' }));
    }
    if (error) throw error;
    // The prompt this answers (feedback_prompts, 191) — cards in פיד and השבוע clear together.
    try {
      for (const number of askedUnder) {
        await supabase.from('feedback_prompts').update({ answered_at: new Date().toISOString() })
          .eq('athlete_id', athleteId).eq('activity_id', String(number)).is('answered_at', null);
      }
    } catch { /* table missing pre-191 */ }

    // Team alert (PRD §1): high difficulty (>=9), reported pain, or an explicit
    // request for feedback → push the coaches so they can reach out.
    // Of several requests with the same pain one takes the alert; an earlier one that died is finished here.
    const taken = ledger && alertId && baseRow.pain === true ? await claimPainAlert(supabase, alertId) : null;
    const claim: PainAlertClaim | null = taken && typeof taken === 'object' && 'objectId' in taken ? taken : null;
    const painNew = claim != null || (painRaised && !ledger);
    // Kept: the pain's record says what else its save said. Anything else new has a record of its own, below.
    const hardNew = kept ? !!claim?.rest.includes('hard') && is.hard : rest.includes('hard');
    const askNew = kept ? !!claim?.rest.includes('ask') && is.ask : rest.includes('ask');
    // Another request took this same save's alert: it says the rest of it too.
    const flag = painNew || ((hardNew || askNew) && !painRaised);
    // Who a pain report reached is said back to the screen, never a silent { success: true }.
    const sent = flag ? await sendFeedbackAlerts(supabase, { athleteId, garminActivityId, painNew, hardNew, askNew, claim }) : null;
    let painTo: PainTo = sent?.painTo ?? null;
    // This save's, or one that a dead request left. A failure here is not the runner's to repair: the answer is
    // saved and the alert stays owed, for the tick or the next save.
    if (kept && garminActivityId != null) {
      for (const why of ['hard', 'ask'] as const) {
        if (!is[why]) continue;
        try {
          const mine = await claimPainAlert(supabase, feedbackAlertId(athleteId, garminActivityId, why));
          if (typeof mine !== 'object' || !('objectId' in mine)) continue;
          await sendFeedbackAlerts(supabase, { athleteId, garminActivityId, painNew: false, hardNew: why === 'hard', askNew: why === 'ask', claim: mine });
        } catch (err) {
          console.error('workout-feedback: an alert is still owed:', (err as Error)?.name);
        }
      }
    }
    // The answer is saved; what is open is the alert. Said as a failure, so the screen keeps the form and the
    // runner sends again: that finishes it, and reaches only whoever has not heard.
    // 500 and not 503: to the apps 503 means nothing was done, any other 5xx that it may have been saved.
    const told = taken === 'busy' && alertId ? await waitForPainAlert(supabase, alertId) : taken;
    if ((claim && sent?.missed) || (taken === 'busy' && !told)) {
      return NextResponse.json({ error: 'saved, but the alert about the pain is not out yet, try again', saved: true }, { status: 500 });
    }
    // Told by an earlier request (its answer may have been lost on the way): the record says whom.
    if (pain === true && told && typeof told === 'object' && 'told' in told) painTo = told.to;

    return NextResponse.json({ success: true, ...(painTo ? { painTo, noCoach: painTo === 'managers' } : {}) });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
