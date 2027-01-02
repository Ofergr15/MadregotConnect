/**
 * Reader for GET /api/academy/hub. The rules live in service-promises / capacity / hub so coach
 * and manager counts come from one function.
 *
 * A table or column that is not there yet reads as empty (migrations are hand-applied). A read that
 * FAILED never does: what the promises are counted from (roster, plans, reports, replies) throws, so
 * the screen says it did not load instead of "nobody is waiting"; everything else is left out and
 * named in `missing`.
 */
import { cancelledEvents, cancelledForShow } from '@/lib/events/cancelled';
import { breakFields, breakOf, settled, type BreakType } from '@/lib/athletes/away';
import { createServerClient } from '@/lib/supabase/server';
import { israelDateAnchor, israelToday, MONDAY_WEEK, planWeekStartOf, shiftWeekStart, weekStartOn, type WeekStartDay } from '@/lib/utils';
import { coachIdsByTrainee } from './trainee-coaches';
import { monthKey } from '@/lib/finance/summary';
import { fetchWeeklyVolume } from '@/lib/athletes/weekly-volume';
import {
  traineePromises, countPromises, oldestUnansweredHours, daysSinceContact, medianReplyHours, planDeadline, PLAN_DEADLINE_HOUR,
  type TraineePromises, type PromiseCounts,
} from './service-promises';
import { capacityOf, loadState, type LoadState } from './capacity';
import { pipeline, roundBuckets, type HubView, type PipelineCounts } from './hub';
import { isRosterTrainee } from './report';
import { readAcademySettings } from './settings-server';
import { readLastWords, type LastWords } from './last-words-server';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { nextWeekDue } from '@/lib/plan-builder/deadline-hub';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;

export interface HubTrainee extends TraineePromises {
  name: string;
  coachIds: string[];
  paused: boolean;
  pauseReason: string | null;
  /** A break with days, on or ahead. This view is the trainee's own, their coach's, or a manager's: all of them may know its kind. */
  availabilityFrom?: string;
  availabilityUntil?: string | null;
  breakType?: BreakType;
  waitingHours: number | null;
  daysSinceContact: number | null;
  hasNextPlan: boolean;
  painOpen: boolean;
}

export interface HubCoach {
  id: string; name: string; active: number; capacity: number; state: LoadState; broken: number;
}

/** A part of the hub that could not be read. Its field is null, empty or absent, and that is not an answer. */
export type HubPart = 'coaches' | 'registered' | 'tests' | 'retention' | 'coach' | 'watch' | 'benchmarks' | 'weeklyKm';

export interface HubPayload {
  view: HubView;
  views: HubView[];
  weekStart: string;
  nextWeekStart: string;
  nextWeekDeadline: string;
  trainees: HubTrainee[];
  counts: PromiseCounts;
  /** Absent when everything was read. */
  missing?: HubPart[];
  coaches?: HubCoach[];
  pipeline?: PipelineCounts;
  roundBuckets?: Array<{ fromSec: number; count: number }>;
  /** Manager only (doc p.3–4 "שייכות ושימור"): counts, never names or amounts. */
  retention?: RetentionCounts;
  me?: TraineeSelf;
}

export interface RetentionCounts {
  /** Active (not paused) trainees this month. */
  active: number;
  /** Of them, a payment is recorded for this month (academy_payments.period). */
  paidThisMonth: number;
  /** Of them, registered to a club event dated this month (Zoom, community event, race). */
  attendedEventThisMonth: number;
}

/** Pure: the three counts from the active ids and two id sets. */
export function retentionCounts(activeIds: string[], paid: Set<string>, attended: Set<string>): RetentionCounts {
  return {
    active: activeIds.length,
    paidThisMonth: activeIds.filter((id) => paid.has(id)).length,
    attendedEventThisMonth: activeIds.filter((id) => attended.has(id)).length,
  };
}

export interface TraineeSelf {
  coach: { id: string; name: string; medianReplyHours: number | null; lastWroteAt: string | null } | null;
  reportOpenFor: string | null;
  lastReport: { workoutDate: string; readAt: string | null; planAdjustedAfter: boolean } | null;
  nextWeekReady: boolean;
  /** Null: not read (`missing`). */
  watch: 'pushed' | 'pending' | 'not_connected' | null;
  benchmarks: Array<{ date: string; seconds: number }>;
  weeklyKm: Array<{ weekStart: string; km: number }>;
}

/** What a read says; `none` when its table or column is not there yet. Throws when it failed. */
async function read<T>(p: PromiseLike<{ data: T | null; error: unknown }>, none: T): Promise<T> {
  const r = await p;
  if (r.error && !isSchemaMissing(r.error)) throw r.error;
  return r.error ? none : (r.data ?? none);
}

/** The same for a list that can pass the 1,000 rows one answer holds. The query must order by `id`. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  try {
    return await fetchAllRows<T>(page);
  } catch (err) {
    if (isSchemaMissing(err)) return [];
    throw err;
  }
}

/** Runs one optional part; a failure names it in `missing` and answers null. */
function optionalParts(missing: HubPart[]) {
  return async <T>(name: HubPart, run: () => Promise<T>): Promise<T | null> => {
    try { return await run(); } catch (err) {
      noteSwallowed(`academy.hub.${name}`, err);
      if (!missing.includes(name)) missing.push(name);
      return null;
    }
  };
}
type Part = ReturnType<typeof optionalParts>;

export async function readHub(opts: {
  view: HubView; views: HubView[]; callerId: string | null; scope: Set<string> | null; now?: Date;
  /** SUNDAY_WEEK (`week=plan`): `me.weeklyKm` on Sunday weeks, and every week off Israel's date. */
  startDay?: WeekStartDay;
}): Promise<HubPayload> {
  const supabase: Db = createServerClient();
  const now = opts.now ?? new Date();
  // Israel's day, not the server's: Sunday 00:00 to 02:00 in Israel is still Saturday in UTC, and counted the week that ended.
  const weekStart = planWeekStartOf(israelToday(now));
  const nextWeekStart = shiftWeekStart(weekStart, 1);

  // Who is in this view: a trainee sees only themself; a coach their pairs; a manager everyone.
  const full = await supabase.from('athletes')
    .select('id, name, status, approved, availability, academy_pause_reason, academy_capacity, role, extra_roles, academy_coach_id, garmin_auth:has_garmin, created_at').eq('is_academy', true);
  if (full.error && !isMissingColumn(full.error)) throw full.error;
  const athletes: any[] = full.error
    ? await read<any[]>(supabase.from('athletes').select('id, name, status, approved, garmin_auth:has_garmin, created_at').eq('is_academy', true), [])
    : full.data ?? [];
  // Staff count trainees who are in the club now: not someone who left, nor one not let in yet (F-01).
  const inView = athletes.filter((a) =>
    opts.view === 'trainee' ? a.id === opts.callerId : isRosterTrainee({ ...a, is_academy: true }) && (opts.scope == null || opts.scope.has(a.id)));
  const ids = inView.map((a) => a.id as string);
  // The trainee's own page stands on the first coach, who is on their own row.
  const links = ids.length ? await coachIdsByTrainee(supabase, ids, full.error ? undefined : inView, { orThrow: opts.view !== 'trainee' }) : new Map<string, string[]>();

  const [plans, reports, coachFb, words] = ids.length ? await Promise.all([
    readAll<any>((from, to) => supabase.from('weekly_plans').select('id, athlete_id, week_start_date, status, created_at, manual:parsed_workouts->manual').in('athlete_id', ids).gte('week_start_date', shiftWeekStart(weekStart, -12)).order('id').range(from, to))
      .then((rows) => rows.filter((p) => p.manual !== true)), // a race that staff wrote is not a week their coach planned
    readAll<any>((from, to) => supabase.from('academy_trainee_reports').select('athlete_id, workout_date, pain, created_at, read_at').in('athlete_id', ids).gte('created_at', new Date(now.getTime() - 60 * 86400000).toISOString()).order('id').range(from, to)),
    readAll<any>((from, to) => supabase.from('academy_workout_feedback').select('athlete_id, author_id, created_at, sent_at').in('athlete_id', ids).gte('created_at', new Date(now.getTime() - 60 * 86400000).toISOString()).order('id').range(from, to)),
    readLastWords(ids),
  ]) : [[], [], [], new Map<string, LastWords>()];

  // A trainee's own page says nothing of a week that waits for its hour.
  const due = opts.view === 'trainee' ? { hour: PLAN_DEADLINE_HOUR, owes: () => true } : await nextWeekDue(supabase, nextWeekStart, now);

  // Next week is planned when it was given to them (lib/plans/given-plan.ts): a draft nobody sent, or a week taken back, is not a plan
  // they have. Not known counts as one, as it did: nobody is called late over a read that failed.
  const next = plans.filter((p) => p.week_start_date === nextWeekStart);
  const noPlan = new Set((await splitGivenPlans(supabase, next)).dropped);
  const hasNext = new Set(next.filter((p) => !noPlan.has(p)).map((p) => p.athlete_id as string));

  const by = <T extends { athlete_id: string }>(rows: T[], id: string) => rows.filter((r) => r.athlete_id === id);
  const trainees: HubTrainee[] = inView.map((a) => {
    const coachIds = links.get(a.id) || [];
    const myReports = by(reports, a.id);
    // The chat counts on both sides, as the inbox reads it: what was typed, not what the app wrote.
    const chat = words.get(a.id);
    const feedback = by(coachFb, a.id).map((f) => new Date(f.sent_at || f.created_at).toISOString()).sort();
    const replies = [...feedback, ...(chat?.staffAt ? [chat.staffAt] : [])];
    const waiting = oldestUnansweredHours([...myReports.map((r) => r.created_at), ...(chat?.traineeAt ? [chat.traineeAt] : [])], replies, now);
    const last = replies.sort().at(-1) || null;
    // A pain report ends with feedback only: a chat line may be about something else.
    const lastFeedback = feedback.at(-1) || null;
    const away = settled(a as { availability?: unknown; academy_pause_reason?: unknown }, israelToday(now));
    const paused = away.availability === 'paused';
    const hasNextPlan = hasNext.has(a.id);
    const input = { athleteId: a.id, coachIds, paused, hasNextPlan: hasNextPlan || !due.owes(a.id), waitingHours: waiting, daysSinceContact: daysSinceContact(last, now) };
    return {
      ...traineePromises(input, nextWeekStart, now, due.hour),
      name: a.name, coachIds, paused, pauseReason: breakOf(a.academy_pause_reason) ? null : a.academy_pause_reason ?? null, ...breakFields(away.break),
      waitingHours: waiting, daysSinceContact: input.daysSinceContact, hasNextPlan,
      painOpen: myReports.some((r) => r.pain && (!lastFeedback || new Date(r.created_at).toISOString() > lastFeedback)),
    };
  });

  const missing: HubPart[] = [];
  const part = optionalParts(missing);
  const payload: HubPayload = {
    view: opts.view, views: opts.views, weekStart, nextWeekStart,
    nextWeekDeadline: planDeadline(nextWeekStart, due.hour).toISOString(),
    trainees, counts: countPromises(trainees),
  };

  if (opts.view === 'manager') {
    // The ceiling is the manager's own setting, the number the pairing board counts against (F-05).
    const coachPart = athletes.length ? await part('coaches', async () => {
      const [rows, settings] = await Promise.all([
        read<any[]>(supabase.from('athletes').select('id, name, status, academy_capacity').in('role', ['academy_coach', 'coach', 'admin']), []),
        readAcademySettings(),
      ]);
      return { rows, cap: capacityOf(settings.coachCapacity) };
    }) : null;
    const cap = coachPart?.cap ?? capacityOf(null);
    const active = new Map<string, number>();
    for (const t of trainees) if (!t.paused) for (const c of t.coachIds) active.set(c, (active.get(c) || 0) + 1);
    payload.coaches = (coachPart?.rows ?? [])
      .filter((c) => active.has(c.id) || (c.academy_capacity != null && c.status !== 'removed' && c.status !== 'disconnected'))
      .map((c) => {
        const n = active.get(c.id) || 0;
        return { id: c.id, name: c.name, active: n, capacity: cap, state: loadState(n, cap), broken: payload.counts.byCoach[c.id] || 0 };
      });
    // "נרשמו": candidates still in the funnel — not accepted (126) and not archived (110). Archived
    // ones counted too, so the number never matched the funnel list (which hides archived by
    // default) and only grew (14.12 report). Before 110 there is no archived_at: the old count stands.
    const candidates = () => supabase.from('academy_candidates').select('id').is('accepted_at', null);
    const registered = await part('registered', async () => {
      const live = await candidates().is('archived_at', null);
      return isMissingColumn(live.error, 'archived_at') ? read<{ id: string }[]>(candidates(), []) : read<{ id: string }[]>(Promise.resolve(live), []);
    });
    payload.pipeline = pipeline(trainees.map((t) => ({ coachIds: t.coachIds, paused: t.paused, hasAnyPlan: by(plans, t.athleteId).length > 0 })), registered?.length ?? null);
    const tests = await part('tests', () => read<any[]>(supabase.from('benchmark_results').select('athlete_id, time_seconds, test_name').in('athlete_id', ids), []));
    if (tests) payload.roundBuckets = roundBuckets(tests.filter((t) => /2000/.test(String(t.test_name || ''))).map((t) => Number(t.time_seconds)));
    // Retention (doc p.3 "שייכות ושימור"): payment recorded this month + an event this month.
    // Three counts beside each other, so one that was not read leaves out all of them.
    const activeIds = trainees.filter((t) => !t.paused).map((t) => t.athleteId);
    // The calendar month we're in, not the month of the plan week's Sunday (wrong on the 1st-6th).
    const month = monthKey(now);   // Israel calendar month; academy_payments.period is a DATE (YYYY-MM-01)
    const [y, m] = month.split('-').map(Number);
    const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;   // a real date, not "-31"
    const retention = await part('retention', async () => {
      const paidRows = activeIds.length ? await read<any[]>(supabase.from('academy_payments').select('athlete_id').eq('period', `${month}-01`).in('athlete_id', activeIds), []) : [];
      // A free month (migration 474) is a row too, and nobody paid for it.
      const free = paidRows.length ? await supabase.from('academy_payments').select('athlete_id').eq('period', `${month}-01`).eq('kind', 'free') : null;
      if (free?.error && !isMissingColumn(free.error)) throw free.error;
      const freeIds = new Set((free?.data ?? []).map((r) => String(r.athlete_id)));
      const dated = await read<any[]>(supabase.from('events').select('id').gte('date', `${month}-01`).lt('date', nextMonth), []);
      // Nobody took part in one that was cancelled.
      const off = dated.length ? await cancelledForShow(() => cancelledEvents(supabase as never)) : new Map();
      const monthEvents = dated.filter((e) => !off.has(String(e.id)));
      const regRows = activeIds.length && monthEvents.length
        ? await read<any[]>(supabase.from('event_registrations').select('athlete_id').eq('status', 'registered')
          .in('event_id', monthEvents.map((e) => e.id)).in('athlete_id', activeIds), [])
        : [];
      return retentionCounts(activeIds, new Set(paidRows.map((r) => String(r.athlete_id)).filter((id) => !freeIds.has(id))), new Set(regRows.map((r) => String(r.athlete_id))));
    });
    if (retention) payload.retention = retention;
  }

  if (opts.view === 'trainee' && opts.callerId) payload.me = await readSelf(supabase, part, opts.callerId, inView[0], trainees[0], reports, coachFb, words.get(opts.callerId)?.staffAt ?? null, plans, now, weekStart, opts.startDay ?? MONDAY_WEEK);
  if (missing.length) payload.missing = missing;
  return payload;
}

async function readSelf(
  supabase: Db, part: Part, id: string, row: any, t: HubTrainee | undefined, reports: any[], coachFb: any[], staffTypedAt: string | null, plans: any[], now: Date, weekStart: string,
  startDay: WeekStartDay,
): Promise<TraineeSelf> {
  const coachId = t?.coachIds[0] ?? null;
  const coach = coachId ? await part('coach', () => read<any>(supabase.from('athletes').select('id, name').eq('id', coachId).maybeSingle(), null)) : null;
  const pairs = reports.map((r) => {
    const reply = coachFb.map((f) => f.sent_at || f.created_at).filter((x) => x >= r.created_at).sort()[0];
    return reply ? { reportAt: r.created_at, replyAt: reply } : null;
  }).filter(Boolean) as Array<{ reportAt: string; replyAt: string }>;
  const lastReport = [...reports].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  const planAfter = lastReport ? plans.some((p) => p.week_start_date === weekStart && p.created_at > lastReport.created_at) : false;
  const nextReady = !!t?.hasNextPlan;
  const delivered = await part('watch', () => read<any[]>(supabase.from('workout_deliveries').select('status').eq('athlete_id', id).gte('workout_date', weekStart), []));
  const watch = !row?.garmin_auth ? 'not_connected' : !delivered ? null : delivered.some((d) => d.status === 'sent' || d.status === 'delivered') ? 'pushed' : 'pending';
  const benchmarks = ((await part('benchmarks', () => read<any[]>(supabase.from('benchmark_results').select('recorded_on, time_seconds, test_name').eq('athlete_id', id).order('recorded_on'), []))) ?? [])
    .filter((b) => /2000/.test(String(b.test_name || ''))).map((b) => ({ date: b.recorded_on, seconds: Number(b.time_seconds) }));
  const weeklyKm = (await part('weeklyKm', async () => {
    const v = await fetchWeeklyVolume(supabase, { athleteIds: [id], weeks: 12, currentWeekStart: weekStartOn(israelDateAnchor(now), startDay), startDay });
    return (v.byAthlete.get(id) || []).map((w) => ({ weekStart: w.weekStart, km: Math.round(w.meters / 100) / 10 }));
  })) ?? [];
  return {
    coach: coach ? { id: coach.id, name: coach.name, medianReplyHours: medianReplyHours(pairs), lastWroteAt: [...coachFb.map((f) => f.sent_at || f.created_at), staffTypedAt].filter(Boolean).map((at) => new Date(at).toISOString()).sort().at(-1) ?? null } : null,
    reportOpenFor: null,
    lastReport: lastReport ? { workoutDate: lastReport.workout_date, readAt: lastReport.read_at ?? null, planAdjustedAfter: planAfter } : null,
    nextWeekReady: nextReady,
    watch,
    benchmarks,
    weeklyKm,
  };
}
