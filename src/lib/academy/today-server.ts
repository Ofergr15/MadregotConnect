import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { activityLocalDateStr, israelNow, israelToday, planWeekStartOf } from '@/lib/utils';
import { planRowsFilter } from '@/lib/plans/scope';
import { isManualPlan } from '@/lib/plans/scope-server';
import { plansForRunner } from '@/lib/plans/given-plan';
import { clubWeekMatters, noClubWeekFor } from '@/lib/plans/club-week';
import { planOutsideFrom } from '@/lib/watch/monitor-only';
import { readPackHistory } from '@/lib/groups/pack-history';
import { youthAthleteIds } from '@/lib/youth/world';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { toBand } from './bands';
import { loadPaceUpdateCard } from './coach-tools-server';
import { loadShownPacks } from './book-server';
import { clubOlderSent } from '@/lib/watch/older-version';
import { dayCards, sentColumns, watchDates, watchKeys, type SentRow, type SentTimes } from './day-cards';
import { sentDateOn } from './sent-date';
import { deliveryStates } from '@/lib/watch/delivery-state';
import { secondWorkouts } from './same-day';
import { withoutTwins } from './twins';
import { showsWorkoutsApart, tellsClubWorkoutsApart, tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { isMissingMatchesTable } from '@/lib/plans/match-athlete-activities';
import { errorCode } from '@/lib/errors/swallowed';
import { goalCard } from './trainee-home';
import { goalTimeText } from './goal';
import { isRunType, shiftDate } from './load';
import { athleteLoads, BACKFILL_DAYS } from './load-server';
import { loadCoachRows, loadGoalCharacterization, loadTraineeUnread } from './me-reads';
import type { TestInvitation } from './testInvite';
import { loadAthleteFeeds, type AthleteFeeds } from './data-feed-server';
import { loadTestState, type TestState } from './test-state';
import {
  buildTraineeToday, EVENING_LOOKAHEAD_HOUR, invitationSlot, todayRace, type TraineeToday,
} from './trainee-today';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

/** The mornings the ranges are read over: 30 before the newest, plus the newest. */
const NIGHTS = 31;

const ME_COLS = 'id, name, gender, group_id, is_academy, academy_coach_id, academy_band_id';
const ME_COLS_FALLBACK = 'id, name, group_id, is_academy';

/** The stored matches of these plans. Not read is an error, as for the week: a workout is not "not done" for that. */
async function readMatches(supabase: Db, athleteId: string, planIds: string[]) {
  const { data, error } = await supabase.from('activity_plan_matches').select('activity_id, workout_key, weekly_plan_id, match_method')
    .eq('athlete_id', athleteId).in('weekly_plan_id', planIds);
  if (error && !isMissingMatchesTable(error)) throw error;
  return (error ? [] : data || []) as Array<{ activity_id: string; workout_key: string; weekly_plan_id: string; match_method?: string | null }>;
}

/** What the home was built from, for a caller that needs more than the payload (the data-coverage check). */
export interface TodayParts {
  loads: Awaited<ReturnType<typeof athleteLoads>>;
  feeds: AthleteFeeds;
  testState: TestState;
}

/**
 * The trainee's own row, the first read of `loadTraineeToday` (null when there is none;
 * a failed read throws: "not read" is not "not a member"). Its own export so GET /api/academy/today can ask it alongside the auth gate — the
 * row is only used once the gate passed (`opts.me`), and nothing of it is answered otherwise.
 */
export async function readTraineeRow(supabase: Db, athleteId: string): Promise<Record<string, unknown> | null> {
  const primary = await supabase.from('athletes').select(ME_COLS).eq('id', athleteId).maybeSingle();
  if (primary.error && isMissingColumn(primary.error)) {
    const fallback = await supabase.from('athletes').select(ME_COLS_FALLBACK).eq('id', athleteId).maybeSingle();
    if (fallback.error) throw new Error(`trainee record not read: ${fallback.error.message}`);
    return fallback.data as Record<string, unknown> | null;
  }
  if (primary.error) throw new Error(`trainee record not read: ${primary.error.message}`);
  return primary.data as Record<string, unknown> | null;
}

/**
 * The academy trainee's home, read and decided: GET /api/academy/today's whole body after
 * its auth gate, and GET /api/admin/trainee-data-coverage's "what will they see on 1", so
 * the check reads exactly what the screen reads and can never drift from it.
 *
 * `write`: price runs that have no stored load yet (migration 142); off under view-as and
 * for the coverage check. `unread: false` skips the Stream unread count. `inMemoryLoads`
 * prices every run in memory (load-server `athleteLoads`), never pending, never stored.
 */
export async function loadTraineeToday(
  supabase: Db,
  athleteId: string,
  opts: {
    write: boolean; now?: Date; unread?: boolean; inMemoryLoads?: boolean;
    /** `readTraineeRow(supabase, athleteId)` already started by the caller; read here when absent. */
    me?: Promise<unknown>;
    /** `?delivery=1`: say where each workout is on its way to the watch (`watchDelivery`, lib/watch/delivery-state.ts). Off: the payload is what it was. */
    deliveryState?: boolean;
  },
): Promise<{ payload: TraineeToday | { isMember: false }; parts: TodayParts | null }> {
  const now = opts.now ?? new Date();
  const today = israelToday(now);
  const evening = israelNow(now).hour >= EVENING_LOOKAHEAD_HOUR;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const me: any = await (opts.me ?? readTraineeRow(supabase, athleteId));
  if (!me || !me.is_academy) return { payload: { isMember: false }, parts: null };

  // Yesterday (1ג's row names its session) through the day after tomorrow (the evening's
  // rest card shows the day after the focus day).
  const days = [-1, 0, 1, 2].map(k => shiftDate(today, k));
  const weekStarts = [...new Set(days.map(d => planWeekStartOf(d)))];
  // Whose the club's week is not: beside the reads below, and asked only when a club week may be their day.
  const outsideP = planOutsideFrom(supabase as never, [athleteId]);
  const noClubRead = Promise.all([readPackHistory(supabase as never, [athleteId], { orThrow: true }), youthAthleteIds(supabase), outsideP])
    .then(([history, youth, outside]) => noClubWeekFor([me], history, youth, { everyWeek: true, outside }));
  noClubRead.catch(() => {});
  // "נשלח לגרמין ב־…" (switch `watch_sent_date`, asked for the trainee). Not read = off.
  const sentOnP = sentDateOn(supabase, athleteId);

  const [
    coaches, unread, paceUpdate, characterization, bandRes, loads, plansRes, packs,
    deliveriesRes, nightsRes, inviteRes, actsRes, feeds, testState,
  ] = await Promise.all([
    loadCoachRows(supabase, athleteId, me.academy_coach_id ?? null),
    opts.unread === false ? Promise.resolve(0) : loadTraineeUnread(athleteId),
    loadPaceUpdateCard(supabase, athleteId, today),
    loadGoalCharacterization(supabase, athleteId),
    me.academy_band_id
      ? supabase.from('academy_bands').select('id, band_number, name, goal, pace_profile').eq('id', me.academy_band_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    // The same series /api/academy/load draws from, so the home's number IS screen 7's.
    athleteLoads(supabase, athleteId, { since: shiftDate(today, -BACKFILL_DAYS), write: opts.write && !opts.inMemoryLoads, today, inMemory: opts.inMemoryLoads }),
    supabase
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, status, athlete_id, created_at')
      .eq('coach_id', COACH_ID)
      .or(planRowsFilter(athleteId))
      .in('week_start_date', weekStarts)
      .order('created_at', { ascending: true }),
    loadShownPacks(supabase),
    sentOnP.then((on) => supabase
      .from('workout_deliveries')
      .select((opts.deliveryState ? `${sentColumns(true)}, error_message, device_confirmed_at` : sentColumns(on)) as ReturnType<typeof sentColumns>)
      .eq('athlete_id', athleteId)
      // The whole weeks: one of these days' workouts may stand on another day (day-cards.ts plannedDate).
      .gte('workout_date', weekStarts[0])
      .lte('workout_date', shiftDate(weekStarts[weekStarts.length - 1], 6))),
    supabase
      .from('athlete_wellness')
      .select('date, sleep_seconds, resting_hr, fetched_at')
      .eq('athlete_id', athleteId)
      .gte('date', shiftDate(today, -NIGHTS))
      .lte('date', today)
      .then(res => (res.error && isMissingColumn(res.error)
        ? supabase.from('athlete_wellness').select('date, sleep_seconds, resting_hr').eq('athlete_id', athleteId)
          .gte('date', shiftDate(today, -NIGHTS)).lte('date', today)
        : res)),
    // The open invitation (migration 112; a missing table reads as none).
    supabase
      .from('academy_test_invitations')
      .select('id, athlete_id, protocol, proposed_slots, confirmed_slot, status')
      .eq('athlete_id', athleteId)
      .in('status', ['proposed', 'confirmed', 'other'])
      .order('created_at', { ascending: false })
      .limit(1),
    // Yesterday's and today's runs: today's "done", yesterday's km.
    supabase
      .from('athlete_activities')
      .select('id, start_time, distance, duration, moving_duration, activity_type, average_hr, source')
      .eq('athlete_id', athleteId)
      .gte('start_time', `${shiftDate(today, -2)}T00:00:00Z`),
    // Whether runs and nights still arrive, and whether a workout can reach the watch.
    loadAthleteFeeds(supabase, athleteId, now.getTime()),
    // Every test, every protocol and status: "צריך טסט", "ממתין לאישור", "טסט ישן".
    loadTestState(supabase, athleteId, today),
  ]);

  // Not read is not "no plan", "did not run" or "not on the watch": the screen says it could not load. A table or a
  // column that is not there yet is none, as before.
  for (const { error } of [plansRes, deliveriesRes, inviteRes, actsRes]) if (error && !isSchemaMissing(error)) throw error;

  // ── The plan days ──
  const tests = loads.tests;
  // An academy-only trainee (no club group) is never handed the CLUB week as theirs —
  // only their own rows; with none, the day is "no plan" and the home says the coach will
  // write it (academy-dash.html). The watch rule below reads the same rows, so a club
  // delivery can't mark their day "on the watch" either.
  // Only what they were given, the rule of the board and of the week's paces (given-plan.ts): a week that was taken back
  // or never sent is not theirs, and one that could not be read is an error. A race beside it is no answer for it.
  // Nor is the club's week a youth's, or a trainee's with no pack when it started (club-week.ts, as the board).
  const stored = (((plansRes.error ? [] : plansRes.data) || []) as any[]).filter(r => !isManualPlan(r) && (me.group_id != null || r.athlete_id === athleteId));
  const noClub = clubWeekMatters(athleteId, stored, { everyWeek: true }) ? await noClubRead : () => false;
  const planRows = await plansForRunner(supabase, stored.filter(r => r.athlete_id || !noClub(athleteId, String(r.week_start_date).slice(0, 10))), athleteId, me.group_id ?? null);
  // Only deliveries of the workout the card shows (day-cards.ts watchDates).
  const deliveries = (deliveriesRes.data || []) as SentRow[];
  const sent: SentTimes | undefined = (await sentOnP) ? { days: new Map(), keys: new Map() } : undefined;
  const older = await clubOlderSent(supabase as never, { athleteId, planRows, deliveries, today });
  const onWatch = watchDates({
    dates: days,
    athleteId,
    planRows,
    deliveries,
    weekStartOf: planWeekStartOf,
    today,
    older,
    sent,
  });
  const acts = ((actsRes.error ? [] : actsRes.data) || []) as Array<{ id: string; start_time: string; distance: number | null; duration?: number | null; moving_duration?: number | null; source?: string | null; activity_type: string | null; average_hr?: number | null }>;
  const ranOn = (date: string) => acts.some(a => isRunType(a.activity_type) && activityLocalDateStr(a.start_time) === date);
  // Whose each run of today and yesterday is (yesterday's card names its session): what the week and the run page read (same-day.ts). Asked only from its start day on.
  // The club's week is asked from its own start day on.
  const clubToo = tellsClubWorkoutsApart(days[days.length - 1]);
  const asked = planRows.filter(r => r.athlete_id === athleteId || (clubToo && !r.athlete_id)).map(r => String(r.id));
  // On a day that is only shown, unread they cost the second workout (null) and not the screen.
  const matches = showsWorkoutsApart(days[days.length - 1]) && asked.length && (ranOn(today) || ranOn(days[0]))
    ? await readMatches(supabase, athleteId, asked).catch((err) => { if (tellsWorkoutsApart(days[days.length - 1])) throw err; console.error('today: whose the runs are was not read:', errorCode(err)); return null; }) : [];
  const dayRuns = withoutTwins(acts.map(a => ({ ...a, athlete_id: athleteId }))).map(a => ({
    id: a.id, date: activityLocalDateStr(a.start_time), distance: Number(a.distance) || 0, duration: Number(a.duration) || 0,
    movingDuration: a.moving_duration != null ? Number(a.moving_duration) : null, activityType: a.activity_type ?? undefined,
  }));
  const sentKeys = watchKeys({ athleteId, planRows, deliveries, today, older, sent });
  const { cards, planWeeks } = dayCards({
    dates: days,
    athleteId,
    groupId: me.group_id ?? null,
    planRows,
    packs,
    tests,
    onWatch,
    doneOn: date => date === today && ranOn(today),
    second: (weekStart, plan) => matches && secondWorkouts(plan.workouts, weekStart, {
      own: plan.own,
      runs: dayRuns,
      stored: new Map(matches.filter(m => String(m.weekly_plan_id) === String(plan.id)).map(m => [m.workout_key, [m.activity_id]])),
      shown: { startOf: new Map(acts.map(a => [a.id, Date.parse(a.start_time)])), sure: new Set(matches.filter(m => m.match_method && m.match_method !== 'auto').map(m => m.activity_id)) },
    }),
    keyOnWatch: (date, key) => sentKeys.has(`${date}|${key}`),
    keys: sentKeys,
    sent,
  });

  // Where each workout is on its way to the watch (pending / received / failed), from the rows already read above (no query of its own),
  // and only when the caller asked (`deliveryState`), so the payload without it is what it was.
  const keyedDays = new Map<string, Set<string>>();
  for (const [date, c] of Object.entries(cards)) {
    const ks = (c.sameDay ?? []).map((o) => o.workoutKey).filter((k): k is string => !!k);
    if (ks.length) keyedDays.set(date, new Set(ks));
  }
  const states = deliveryStates(opts.deliveryState ? (deliveries as unknown as Array<Parameters<typeof deliveryStates>[0][number]>).filter(r => String(r.workout_date).slice(0, 10) >= days[0] && String(r.workout_date).slice(0, 10) <= days[days.length - 1]) : [], keyedDays);
  for (const [date, c] of Object.entries(cards)) {
    const mine = states.byDate.get(date);
    if (mine) c.watchDelivery = mine;
    for (const o of c.sameDay ?? []) {
      const st = o.workoutKey ? states.byKey.get(`${date}|${o.workoutKey}`) : undefined;
      if (st) o.watchDelivery = st;
    }
  }

  // ── The invitation ──
  const inviteRow = inviteRes.error ? null : ((inviteRes.data || [])[0] as Record<string, unknown> | undefined) ?? null;
  const invitation: TestInvitation | null = inviteRow
    ? {
      id: String(inviteRow.id),
      athleteId,
      protocol: String(inviteRow.protocol || '30min'),
      proposedSlots: (Array.isArray(inviteRow.proposed_slots) ? inviteRow.proposed_slots : []).filter((s): s is string => typeof s === 'string'),
      confirmedSlot: typeof inviteRow.confirmed_slot === 'string' ? inviteRow.confirmed_slot : null,
      status: String(inviteRow.status || 'proposed') as TestInvitation['status'],
    }
    : null;
  const slot = invitation ? invitationSlot(invitation) : null;
  const slotMs = slot ? Date.parse(slot) : NaN;

  // ── The race ──
  const band = bandRes.data ? toBand(bandRes.data as never) : null;
  const race = todayRace({
    goal: goalCard(characterization, band, today),
    raceName: characterization?.targetRace ?? null,
    raceDate: characterization?.targetRaceDate ?? null,
    // The trainee's own goal time (migration 144) before the band's.
    bandGoal: (characterization?.goalTimeSec ? goalTimeText(characterization.goalTimeSec) : null) || band?.paceProfile?.marathonGoal || band?.goal || null,
  });

  const coach = coaches.data[0] ?? null;
  const payload: TraineeToday = buildTraineeToday({
    today,
    evening,
    cards,
    planWeeks,
    weekStartOf: (d) => planWeekStartOf(d),
    athlete: { id: me.id, name: me.name, gender: me.gender === 'female' || me.gender === 'male' ? me.gender : null },
    coach: coach ? { id: coach.id, name: coach.name, avatarUrl: coach.avatar_url || null } : null,
    unread,
    paceUpdate: paceUpdate.card,
    invitation,
    invitationDate: Number.isFinite(slotMs) ? israelToday(new Date(slotMs)) : null,
    hasUsableTest: tests.length > 0,
    test: testState,
    feed: { run: feeds.run, night: feeds.night },
    canWatch: feeds.canWatch,
    monitorOnly: (await outsideP).has(athleteId),
    pending: loads.pending,
    loads: loads.rows,
    tests,
    nights: ((nightsRes.error ? [] : nightsRes.data) || []).map((n: any) => ({
      date: String(n.date).slice(0, 10), sleep_seconds: n.sleep_seconds ?? null, resting_hr: n.resting_hr ?? null, fetched_at: n.fetched_at ?? null,
    })),
    race,
    yesterdayTitle: cards[days[0]]?.title ?? null,
    distances: Object.fromEntries(acts.map(a => [a.id, Number(a.distance) || 0])),
    avgHr: Object.fromEntries(acts.map(a => [a.id, Number(a.average_hr) > 0 ? Number(a.average_hr) : null])),
  });  return { payload, parts: { loads, feeds, testState } };
}
