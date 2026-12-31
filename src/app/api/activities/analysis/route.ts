import { withServerTiming } from '@/lib/perf/server-timing';
/**
 * GET /api/activities/analysis?activityId=<uuid>
 *
 * What the run page reads beyond the charts (mockup ~/.cache/madregot/run-page-v4.html,
 * Ofer 2026-10-20): the workout the watch ran — its steps merged out of the laps and scored
 * against the runner's pack target (lib/run-analysis/workout) — the cool-down when it was
 * saved as a run of its own, workouts like it in the last two months, the fastest stretches
 * inside the run, heart rate in each recovery, cadence and stride per rep, the weather and
 * what it cost, and Training Effect when the sync stored it.
 *
 * Same visibility as /api/activities/stream: any verified member; the heart-rate pieces only
 * for whoever may see this runner's heart-rate line.
 * The similar sessions (the runner's comparable workouts) only for the runner and staff (ROLE-AUDIT S1).
 *
 * `include=record_line` adds `recordLine`: the records this run set, [{ bucket, seconds, current, previous? }] (lib/prs/run-record-line),
 * read off the same stored table as `prs`. `previous` = { seconds } of the record before it, for a teammate by the same rule as `prs`.
 * Never where the pace is hidden from this caller; not read = the field is not there. Asked for only by an app with
 * `native_run_record_line` on.
 *
 * `include=main_run` adds `mainRun`, `linked` seen from the other side: on a warm-up or a cool-down (up to 6 km), the longer run within
 * 45 minutes of it, in the shape of `linked`, by the same mark rule. null = none, or not for this caller.
 */
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { youthWeatherPointWithheld } from '@/lib/youth/no-weather-point';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { runPrivateFromCaller, runsToLeaveOut } from '@/lib/feed/private-run';
import { readHiddenStats, type MaskedStat } from '@/lib/activities/hidden-stats';
import { isPendingAthlete, seesPending } from '@/lib/auth/pending-athletes';
import { loadActivityStream } from '@/lib/garmin/stream-store';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { mayViewHrTrace, readHrTracePublic } from '@/lib/athletes/hr-trace-privacy';
import { packIndexOn } from '@/lib/groups/pack-moves';
import { athleteHidesPace } from '@/lib/records/pace-privacy';
import { readClubRecords } from '@/lib/prs/club-records-store';
import { boardForViewer, marksUnread, readBoardMarks } from '@/lib/prs/only-me-board';
import { runsWithToldTime } from '@/lib/prs/earlier-run';
import { mayHoldRecord, readRecordLine, type RunRecordLine } from '@/lib/prs/run-record-line';
import { ownPriorRecord, priorRecordFromSnapshot, priorRecordRunId } from '@/lib/prs/prior-record';
import { readPrOverrides } from '@/lib/prs/overrides-store';
import { mayShowAsRecord, ownBreaks, readContext } from '@/lib/result-approval/readers';
import { approvalMode } from '@/lib/result-approval/store';
import { classifyWorkout } from '@/lib/plans/session-summary';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bestEffort, heatCostSec, readWorkout, recoveries, technique, withoutVerdict, type Seg, type Workout, type WStep } from '@/lib/run-analysis/workout';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { UUID_RE, activityCacheControl, badActivityId } from '@/lib/activities/activity-id';
import { errorCode } from '@/lib/errors/swallowed';
export const dynamic = 'force-dynamic';

const EFFORTS: Array<[string, number]> = [['400', 400], ['1k', 1000], ['mile', 1609], ['5k', 5000], ['10k', 10000]];
const PR_RANGE = { '5k': 5000, '10k': 10000 };
/** A warm-up or a cool-down is no longer than this. */
const PIECE_M = 6000;
/** How many recent runs the similar-sessions search looks at. */
const SIMILAR_WINDOW = 120;
/** Laps are read for this many candidates at a time. */
const SIMILAR_BATCH = 40;
/** How many similar sessions the page shows. */
const SIMILAR_SHOWN = 4;

async function weather(lat: number, lng: number, localIso: string): Promise<{ tempC: number; dewC: number; humidity: number; feelsC: number | null; hours: Array<{ h: number; tempC: number }> } | null> {
  const date = localIso.slice(0, 10); const hour = Number(localIso.slice(11, 13));
  const recent = Date.now() - Date.parse(`${date}T12:00:00Z`) < 6 * 86_400_000;
  const base = recent ? 'https://api.open-meteo.com/v1/forecast' : 'https://archive-api.open-meteo.com/v1/archive';
  const q = `latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&hourly=temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature&timezone=Asia%2FJerusalem&${recent ? 'past_days=7&forecast_days=1' : `start_date=${date}&end_date=${date}`}`;
  try {
    const res = await fetch(`${base}?${q}`, { next: { revalidate: recent ? 3600 : 30 * 86_400 }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const j = await res.json() as { hourly?: { time: string[]; temperature_2m: number[]; relative_humidity_2m: number[]; dew_point_2m: number[]; apparent_temperature?: number[] } };
    const h = j.hourly; if (!h) return null;
    const i = h.time.findIndex((t) => t === `${date}T${String(hour).padStart(2, '0')}:00`);
    if (i < 0 || h.temperature_2m[i] == null) return null;
    // The temperature through the hours of that day, for the graph beside the run. Whole hours of Israel, 0 to 23.
    const hours = h.time.flatMap((t, k) => (t.startsWith(`${date}T`) && h.temperature_2m[k] != null ? [{ h: Number(t.slice(11, 13)), tempC: h.temperature_2m[k] }] : []));
    return { hours, tempC: h.temperature_2m[i], dewC: h.dew_point_2m[i], humidity: h.relative_humidity_2m[i], feelsC: h.apparent_temperature?.[i] ?? null };
  } catch { return null; }
}

/** The workout with every heart-rate figure removed (the runner hid heart rate on this run). */
function withoutHr(w: Workout): Workout {
  const strip = (s: Seg): Seg => ({ ...s, hr: null, maxHr: null });
  return { ...w, segments: w.segments.map(strip), reps: w.reps.map(strip), strides: w.strides.map(strip), avgHr: null };
}

/** The club's own line between a long run and a normal one (lib/plans/session-summary). */
const LONG_RUN_M = 20000;

/** Was the plan session this run is matched to a quality one or a long run? */
async function plannedHard(supabase: ReturnType<typeof createServerClient>, activityId: string): Promise<boolean> {
  try {
    const { data: m } = await supabase.from('activity_plan_matches').select('weekly_plan_id, workout_key, group_number').eq('activity_id', activityId).maybeSingle();
    if (!m) return false;
    const { data: plan } = await supabase.from('weekly_plans').select('parsed_workouts').eq('id', m.weekly_plan_id).maybeSingle();
    const w = workoutPlanForGroup(plan?.parsed_workouts, Number(m.group_number) || 1)?.workouts.find((x: ParsedWorkout) => x.workoutKey === m.workout_key);
    if (!w) return false;
    return ['intervals', 'tempo', 'fartlek', 'progressive', 'long_run'].includes(classifyWorkout(w));
  } catch { return false; }
}

async function handleGET(request: Request) {
  const query = new URL(request.url).searchParams;
  const activityId = query.get('activityId');
  if (!activityId || !UUID_RE.test(activityId)) return badActivityId();
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const supabase = createServerClient();
  try {
    const { data: row, error } = await supabase.from('athlete_activities')
      .select('id, athlete_id, activity_type, start_time, distance, duration, average_pace, start_lat, start_lng, laps, executed_workout')
      .eq('id', activityId).maybeSingle();
    if (error) throw error;
    if (!row) return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    // Everything that needs only the row goes out in ONE wave (it was ~8 round trips in a
    // row). The visibility checks are still decided first below, before anything is shaped
    // or returned, so a hidden run answers 404 exactly as before — only sooner.
    // Stats the runner hid in the share sheet: masked for everyone but the runner and staff;
    // a failed read hides them all (lib/activities/hidden-stats). Hidden heart rate now also
    // closes the trace here, as /api/activities/stream already did.
    const selfOrStaff = mayActFor(caller, row.athlete_id);
    const day = String(row.start_time).slice(0, 10);
    const [pendingHidden, testHidden, privateHidden, hidden, runnerAllows, stream, packOf, te, sameDayRes] = await Promise.all([
      row.athlete_id && !seesPending(caller, row.athlete_id) ? isPendingAthlete(supabase, row.athlete_id) : false,
      // A QA test account's runs read as not there to everyone but itself and staff (migration 201).
      // …and a test-account caller sees only its demo group's runs (App Review).
      row.athlete_id ? hiddenFromCaller(supabase, caller, row.athlete_id) : false,
      // ROLE-AUDIT S2: a run marked "רק אני" — its author and staff only (lib/feed/private-run).
      runPrivateFromCaller(supabase, caller, row.id, row.athlete_id),
      selfOrStaff ? new Set<MaskedStat>() : readHiddenStats(supabase, row.id),
      selfOrStaff ? null : readHrTracePublic(supabase, row.athlete_id),
      loadActivityStream(supabase, row.id),
      packIndexOn(supabase, row.athlete_id),
      // Migration 160; until it is applied the read fails and the card stays away.
      supabase.from('athlete_activities').select('training_effect').eq('id', row.id).maybeSingle(),
      // The cool-down (or warm-up) saved as a run of its own the same morning.
      supabase.from('athlete_activities').select('id, start_time, distance, duration').or(RUNS_ONLY_OR)
        .eq('athlete_id', row.athlete_id).neq('id', row.id)
        .gte('start_time', `${day}T00:00:00`).lte('start_time', `${day}T23:59:59`),
    ]);
    const packIndex = packOf && packOf(day);
    if (pendingHidden || testHidden || privateHidden) {
      return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    }
    // Only after the visibility checks: it sends the run's start point to a third party,
    // which a run hidden from this caller must not cause. Overlaps everything below.
    // S5 (flag `youth_no_weather_point`, club scope, default off): a U21 youth's start point is never sent to
    // Open-Meteo — no conditions card for a youth's run, for anyone. Fails closed on a failed youth / flag read.
    const noWeatherPoint = await youthWeatherPointWithheld(supabase, row.athlete_id);
    const condRead = !noWeatherPoint && row.start_lat && row.start_lng ? weather(row.start_lat, row.start_lng, String(row.start_time)) : Promise.resolve(null);
    const hidePace = hidden.has('pace');
    const hrOk = selfOrStaff || mayViewHrTrace({ isSelfOrStaff: false, runnerAllows: runnerAllows === true, hiddenOnThisRun: hidden.has('heart_rate') });
    const laps = normalizeStoredLaps(stream?.laps ?? row.laps) as never;
    const workout = readWorkout(laps, row.executed_workout as { steps?: WStep[] } | null, packIndex ?? 0);

    const series = stream?.series as { t?: number[]; d?: number[]; hr?: number[]; cad?: number[]; v?: number[] } | undefined;
    const tr = series?.t && series?.d && series.t.length === series.d.length ? { t: series.t, d: series.d, hr: hrOk ? series.hr : undefined, cad: series.cad } : null;
    const total = row.distance || 0;

    // The fastest stretches of the run, and the runner's best 5K / 10K to hold them against.
    const efforts = tr ? EFFORTS.filter(([, m]) => total >= m * 1.02).map(([k, m]) => {
      const b = bestEffort(tr, m);
      return b ? { key: k, meters: m, seconds: b.seconds, start: b.start, rep: workout ? workout.reps.findIndex((r) => b.start >= r.start - 20 && b.start + b.seconds <= r.start + r.seconds + 20) + 1 || null : null } : null;
    }).filter(Boolean) : [];
    // The runner's 5K / 10K record not counting this run — the same records the profile shows
    // (lib/prs: the fastest stretch inside any run, their own exclusions and stated times),
    // read off the stored club records table (club-records-store) instead of re-walking the
    // runner's whole history on every run page open. A missing snapshot means no records shown.
    const prs: Record<string, { seconds: number; date: string | null } | null> = {};
    const wanted = Object.keys(PR_RANGE).filter((k) => efforts.some((e) => e!.key === k));
    // The records, the similar sessions and the "was this planned hard" read depend on
    // the first wave only, not on each other: one more wave, not three.
    let priorUnread = false;
    // One read of the stored table, for the records beside the run and for the run's own.
    const readBoard = async () => {
      const [whole, marks, approvals] = await Promise.all([readClubRecords(supabase).catch(() => null), selfOrStaff ? null : readBoardMarks(supabase, caller), approvalMode(supabase)]);
      priorUnread = marksUnread(marks);
      const snapshot = whole && await boardForViewer(supabase, whole, marks, row.athlete_id ? [row.athlete_id] : []);
      return { whole, snapshot, approvals };
    };
    let board: ReturnType<typeof readBoard> | null = null;
    const prsWork = (async () => { if (wanted.length) {
      const { whole, snapshot, approvals } = await (board ??= readBoard());
      for (const k of wanted) prs[k] = priorRecordFromSnapshot(snapshot, row.athlete_id, k, row.id);
      // A teammate gets it when they may be told of the run it is from (earlier-run). When not, there is none: an older one is not
      // the record this run is held against. A stated time has no run.
      if (row.athlete_id && !selfOrStaff) {
        const from = new Map(wanted.map((k) => [k, priorRecordRunId(whole, row.athlete_id, k, row.id)]));
        const told = await runsWithToldTime(supabase, caller, row.athlete_id, wanted.flatMap((k) => (prs[k] && from.get(k)) || []));
        for (const k of wanted) {
          const id = from.get(k) ?? null;
          if (id !== priorRecordRunId(snapshot, row.athlete_id, k, row.id) || (id && !told.has(id))) prs[k] = null;
        }
      }
      if (approvals === 'off' || (approvals === 'unknown' && snapshot && !snapshot.approvals)) return;
      // `club_result_approval`: the club table lacks what still waits. The runner and staff compare with their real record; for
      // anybody else a stretch that may not be shown as a result has no record beside it, so nothing says it broke one.
      if (selfOrStaff) {
        const [own, stated] = await Promise.all([ownBreaks(supabase, row.athlete_id), readPrOverrides(supabase, row.athlete_id).catch(() => [])]);
        for (const k of wanted) prs[k] = ownPriorRecord(prs[k], own[k], stated.find((o) => o.bucketKey === k), row.id);
        return;
      }
      const beats = wanted.filter((k) => prs[k] && efforts.some((e) => e!.key === k && e!.seconds <= prs[k]!.seconds));
      const ctx = beats.length ? await readContext(supabase, row.athlete_id) : null;
      const run = { activityId: row.id, startAt: row.start_time, distanceM: row.distance, durationSec: row.duration };
      if (ctx) for (const k of beats) if (!mayShowAsRecord(ctx, row.athlete_id, k, { ...run, seconds: efforts.find((e) => e!.key === k)!.seconds })) prs[k] = null;
    } })();

    const asks = (query.get('include') ?? '').split(',');
    const asksLine = asks.includes('record_line');
    const readsLine = asksLine && !!row.athlete_id && !hidePace && mayHoldRecord(row);
    const lineWork: Promise<RunRecordLine[] | null> = !readsLine ? Promise.resolve(asksLine ? [] : null) : (async () => {
      const { whole, snapshot, approvals } = await (board ??= readBoard());
      if (priorUnread) return null;
      const waits = !(approvals === 'off' || (approvals === 'unknown' && snapshot && !snapshot.approvals));
      const own = waits && selfOrStaff ? await ownBreaks(supabase, row.athlete_id) : undefined;
      return readRecordLine(supabase, { run: row, athleteId: row.athlete_id, snapshot, own, publicOnly: waits && !selfOrStaff,
        teammate: selfOrStaff ? undefined : { whole, told: (ids) => runsWithToldTime(supabase, caller, row.athlete_id, ids) } });
    })();

    const startMs = Date.parse(String(row.start_time).slice(0, 19) + 'Z');
    const endMs = startMs + (row.duration || 0) * 1000;
    const sameDay = sameDayRes.data;
    const beside = (sameDay || []).map((a) => ({ ...a, s: Date.parse(String(a.start_time).slice(0, 19) + 'Z') }))
      .filter((a) => ((a.s >= endMs - 60_000 && a.s - endMs <= 45 * 60_000) || (a.s + (a.duration || 0) * 1000 <= startMs + 60_000 && startMs - (a.s + (a.duration || 0) * 1000) <= 45 * 60_000)));
    const linked = beside.find((a) => (a.distance || 0) <= PIECE_M);
    const main = asks.includes('main_run') && total <= PIECE_M ? beside.find((a) => (a.distance || 0) > PIECE_M) : undefined;
    const told = (a: (typeof beside)[number] | undefined) => a ? { id: a.id, start: String(a.start_time).slice(11, 16), km: Math.round((a.distance || 0) / 100) / 10, after: a.s >= endMs - 60_000 } : null;
    const extra = told(linked);
    const mainRun = told(main);

    // It has a mark of its own: read by the rule of every list, and not read = left out.
    const others = [linked, main].flatMap((a) => a ? [{ id: a.id, athlete_id: row.athlete_id }] : []);
    const leftOutRead = others.length && !selfOrStaff ? runsToLeaveOut(supabase, caller, others) : null;

    // Workouts like this one in the last nine weeks: reps within 25% of today's length.
    let similar: Array<{ id: string; date: string; title: string; avgPace: number }> = [];
    const similarWork = (async () => {
    // A workout read without reps (an old run's steps) has no length to compare: it used to
    // throw here and fail the whole analysis with a 500 (10-23).
    const len = workout?.reps[0]?.meters ?? 0;
    // ROLE-AUDIT S1: the runner's past comparable workouts are their own and staff's — a
    // teammate gets none, so the search is not even run for one.
    if (selfOrStaff && workout && len > 0) {
      // Two steps: the candidate window first (ids + start times only, newest first — ordered
      // BEFORE the limit, so the cap keeps the most recent runs and not whatever the planner
      // returned first), then laps for those runs only, newest batch first, stopping once the
      // SIMILAR_SHOWN most recent matches are in hand — the same four the full read picked.
      const { data: candidates } = await supabase.from('athlete_activities').select('id, start_time')
        .eq('athlete_id', row.athlete_id).neq('id', row.id).not('laps', 'is', null)
        .gte('start_time', new Date(startMs - 63 * 86_400_000).toISOString().slice(0, 10)).lt('start_time', String(row.start_time))
        .order('start_time', { ascending: false }).order('id').limit(SIMILAR_WINDOW);
      const ids = ((candidates || []) as Array<{ id: string }>).map((a) => a.id);
      const found: typeof similar = [];
      for (let i = 0; i < ids.length && found.length < SIMILAR_SHOWN; i += SIMILAR_BATCH) {
        const { data: past } = await supabase.from('athlete_activities').select('id, start_time, laps, executed_workout')
          .in('id', ids.slice(i, i + SIMILAR_BATCH));
        for (const a of past || []) {
          const w = readWorkout(normalizeStoredLaps(a.laps) as never, a.executed_workout as { steps?: WStep[] } | null, packOf?.(String(a.start_time)) ?? 0);
          const m = w?.reps[0]?.meters;
          if (w && m && Math.abs(m - len) / len <= 0.25) found.push({ id: a.id, date: String(a.start_time).slice(0, 10), title: w.title, avgPace: w.avgPace });
        }
      }
      // A batch can add more than needed: keep the most recent SIMILAR_SHOWN, oldest first.
      similar = found.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).slice(-SIMILAR_SHOWN);
    }
    })();
    // "How much faster in other conditions" is for the runs where the pace is the point — a
    // quality session or a long run (Ofer, 2026-10-21) — not every easy jog.
    // The records this run is held against are the runner's record TIMES: hidden from a
    // teammate when the runner hides pace at all (2026-11-23, lib/records/pace-privacy.ts).
    const [, , cond, recordsHidden, line] = await Promise.all([prsWork, similarWork, condRead,
      !selfOrStaff && (wanted.length || readsLine) ? athleteHidesPace(supabase, row.athlete_id) : Promise.resolve(false), lineWork]);
    const recordLine = hidePace || recordsHidden ? asksLine ? [] : null : line;
    const hard = !workout && total < LONG_RUN_M && cond ? await plannedHard(supabase, row.id) : false;
    const paceMatters = !!workout || total >= LONG_RUN_M || hard;
    const pace = row.average_pace || (total ? (row.duration || 0) / (total / 1000) : 0);
    const teRow = te.error ? null : (te.data as { training_effect?: { aerobic?: number; anaerobic?: number; label?: string | null; load?: number | null; recoveryHours?: number | null } | null } | null)?.training_effect ?? null;

    // Hidden pace: the blocks that are a pace or derived from one are withheld — the rep
    // paces (workout), best efforts and the records they are held against, similar sessions'
    // average pace, and the heat cost in seconds per km. Heart-rate recovery (gated by hrOk
    // above), cadence per rep, the weather itself, the linked cool-down's distance and
    // the training effect are not pace and stay. Stride goes: with the cadence it is the rep's pace.
    // Hidden heart rate: the lap averages inside the workout (every segment's, rep's and
    // stride's hr / maxHr, and avgHr) go too — /details and /stream already null them. Only
    // an explicit hide does this: a runner who merely switched the HR line off (hrOk false,
    // nothing hidden) keeps the lap averages teammates have always seen.
    const noHr = !workout || hidePace ? null : hidden.has('heart_rate') ? withoutHr(workout) : workout;
    // ROLE-AUDIT S1: a teammate's run carries no verdict against the plan (withoutVerdict).
    // The runner's pack not read: nobody's does, in the same form, which every client already draws.
    const noVerdict = !selfOrStaff || packIndex == null;
    const shownWorkout = noHr && noVerdict ? withoutVerdict(noHr) : noHr;
    return NextResponse.json({
      workout: shownWorkout,
      linked: extra && !(await leftOutRead)?.has(extra.id) ? extra : null,
      ...(asks.includes('main_run') ? { mainRun: mainRun && !(await leftOutRead)?.has(mainRun.id) ? mainRun : null } : {}),
      similar: hidePace || !selfOrStaff ? [] : similar,
      efforts: hidePace ? [] : efforts, prs: hidePace || recordsHidden ? {} : prs,
      ...(recordsHidden && !hidePace && wanted.length ? { prsPaceHidden: true } : {}),
      ...(recordLine ? { recordLine } : {}),
      recovery: tr && workout ? recoveries(tr, workout) : [],
      technique: tr && workout ? technique(tr, workout).map((x) => (hidePace ? { ...x, stride: null } : x)) : [],
      conditions: cond ? { ...cond, costSec: hidePace ? null : workout ? heatCostSec(cond.tempC, cond.dewC, workout.avgPace) : heatCostSec(cond.tempC, cond.dewC, pace), calc: hidePace ? false : paceMatters } : null,
      trainingEffect: teRow,
      hrVisible: hrOk,
      ...(hidePace ? { paceHidden: true } : {}),
      ...(shownWorkout && noVerdict ? { verdictHidden: true } : {}),
    // Without the trace (it lands minutes after the run), the pack or the marks (`only_me_everywhere`) the answer is partial: never kept.
    }, { headers: { 'Cache-Control': tr && packIndex != null && !priorUnread ? activityCacheControl(selfOrStaff && !recordLine?.length) : 'no-store' } });
  } catch (err) {
    console.error('[activities/analysis] failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
