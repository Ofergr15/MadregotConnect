import { youthAthleteIds } from '@/lib/youth/world';
import type { SupabaseClient } from '@supabase/supabase-js';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { buildPlanWeek } from '@/lib/athletes/plan-week';
import { lastWeekSummary, type LastWeekSummary } from '@/lib/home/today';
import { joinedOn } from '@/lib/athletes/joined';
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { inOwnWeek, pickPlan, planRowsFilter, rowsForReader, withoutDraftsFor } from '@/lib/plans/scope';
import { pickedOneByHand } from '@/lib/plans/by-hand';
import { breakdownForLane } from '@/lib/plans/lane-breakdown';
import { ownPlanRowsCount, withoutOwnRows, youthPlanReader } from '@/lib/plans/scope-server';
import { clubWeekRuleOn, loadNoClubWeek } from '@/lib/plans/club-week';
import type { Lane } from '@/lib/academy/group-lane';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { groupNumberForAthlete } from '@/lib/plans/match-athlete-activities';
import { daySessionWorkouts } from '@/lib/day-session/week-merge';
import { parseRecordUrl, BUCKET_LABEL } from '@/lib/publish/model';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { loadQualitySession, loadQualityWorkout, type PublishedOnly } from '@/lib/quality-session/server';
import { mainSet, parseParts, partLabel, targetFor } from '@/lib/quality-session/parts';
import { runnersOf } from '@/lib/quality-session/model';
import { displaySplits } from '@/lib/activities/km-splits';
import { toRoute } from '@/lib/feed/project';
import { loadPictureLine } from '@/lib/share/picture-route';
import { markKm, pairKm, planKmPaces, type KmMark } from './long';
import { weekTargetRange, type WeekPlanTotals } from '@/lib/plans/week-target';
import { cleanLayout, memberChoices, pickTheme, pickWorkout, type StoryLayout, type Theme, type WorkoutPick } from './layout';
import { addDays, storyWindow, weekdayOf, type StoryWindow, type WeekNumbers } from './model';
import { buildWeekSummary, planHasDistances, planWeekOfSummary, type SummaryPlan, type SummaryRun, type SummaryWindow, type WeekSummary } from './summary';

/**
 * "השבוע שלך" — what one athlete's week story is made of (lib/week-story/model.ts for the
 * rules, components/week-story/WeekStory for the slides). Every number comes from the
 * calculation the app already shows elsewhere, so the story and the home's "השבוע שעבר"
 * agree: planWeek + lastWeekSummary for km and plan, the record alerts for records, the
 * quality-session screen's reading of the reps, the pack as the home's pack card ranks it.
 */

type Db = SupabaseClient;
/**
 * The week story and the weekly summary (and its push, and the week card) are the RUNNER's: an
 * admin's preview reads them as they will go out. So their plan never includes a draft, whoever
 * asks (Q-220) — the reader of the story is the runner, never staff.
 */
const STORY_READER_IS_STAFF = false;
const DAY_MS = 86_400_000;

export interface StoryRecord { label: string; seconds: number | null }
/** `vs`: the set's pace minus the plan's (seconds per km), as the quality screen reads it. */
export interface StoryQuality { label: string; day: number; reps: number[]; target: number[]; vs: number }
/** The long run: per km of the plan's main block, the pace run and the plan's band. */
export interface StoryLong {
  day: number; km: number; name: string; kms: Array<{ p: number; lo: number; hi: number; mark: KmMark }>; onPlan: number;
  /** The run's route for the collage's thumbnail ([lat, lng], at most 60 points), when it has GPS. */
  route?: Array<[number, number]>;
  /** `route` is a shared picture's, already cut on the server (lib/share/picture-route.ts); none = no line. `run`: which run, to ask again before sending. */
  routeCut?: { run: string };
}
/** The week's body and effort numbers beside the km (cards: "השבוע במספרים"). Null = no data that week. */
export interface WeekMore { km: number; seconds: number; runs: number; hr: number | null; elev: number | null; load: number | null; sleep: number | null; rhr: number | null }
export interface StoryPackRow { name: string; km: number; me: boolean; avatarUrl: string | null }
export interface StoryPack { name: string; rank: number; of: number; lastRank: number | null; top: StoryPackRow[] }
export interface StoryClub { km: number; runners: number; records: number; marathons: number }
/** `nextKm` is next week at its long end; `nextKmMin` its short end, only when the two differ (item 134). */
export interface StoryAcademy { comments: number; score: number | null; nextSessions: number; nextKm: number | null; nextKmMin?: number }

/** Next week's kilometres for the story: the week's target range, whole km. Pure. */
export function nextWeekKm(plan: WeekPlanTotals | null | undefined): Pick<StoryAcademy, 'nextKm' | 'nextKmMin'> {
  const nextKm = plan ? Math.round(plan.weekTotalMax || plan.weekRequiredMin || 0) || null : null;
  const min = Math.round(weekTargetRange(plan ? { ...plan, hasPlan: true } : null)?.min ?? 0);
  return { nextKm, ...(nextKm && min > 0 && min < nextKm ? { nextKmMin: min } : {}) };
}

export interface WeekStory {
  athleteId: string;
  name: string;
  window: StoryWindow;
  numbers: WeekNumbers;
  /** Planned per day (km, 0 = rest), Sunday first, and which planned days were dropped. */
  plannedKm: number[] | null;
  missed: boolean[];
  biggestInWeeks: number;
  /** The plan weeks' km, oldest first, this one last — for the streak on the cards. */
  weeksKm: number[];
  /** This week's and last week's effort and body numbers (weekStats), for the cards and their deltas. */
  more?: { now: WeekMore; last: WeekMore | null };
  quality: StoryQuality | null;
  pack: StoryPack | null;
  club: StoryClub | null;
  academy: StoryAcademy | null;
  /** The member chose not to see their pack's table (notification_prefs.weekStory.hidePack). */
  hidePack: boolean;
  long: StoryLong | null;
  /** The workouts this week has (only these can be picked) and the one the slide shows. */
  workouts: WorkoutPick[];
  workout: WorkoutPick | null;
  /** The club's layout (missing column = the default), the background shown, the member's own picks. */
  layout: StoryLayout;
  theme: Theme;
  mine: { workout: WorkoutPick | null; theme: Theme | null; name: string | null };
  /** What this person hides, for the pictures (lib/share/mask.ts); the route adds it. Absent = not known. */
  shareHidden?: string[];
}

const runCols = 'id, activity_name, activity_type, start_time, distance, duration';

async function runsBetween(db: Db, athleteId: string, from: string, to: string): Promise<RunActivityRow[]> {
  return fetchAllRows<RunActivityRow>((a, b) => db.from('athlete_activities').select(runCols)
    .eq('athlete_id', athleteId).gte('start_time', `${from}T00:00:00`).lt('start_time', `${to}T00:00:00`)
    .order('start_time').order('id').range(a, b));
}

/**
 * The plan this athlete was asked to run that week: their own academy week, else their pack's lane.
 *
 * `isStaff` is the READER's flag (Q-220): for anyone else draft rows are dropped before the pick,
 * exactly as /api/dashboard/weekly does (`withoutDraftsFor`), so a week the coach has only saved
 * as a draft is no plan here too — not "מתוך 46 בתוכנית" beside a השבוע that says unpublished.
 *
 * Throws when the plan was not read. As "no plan" the week was only its one-day sessions, and a runner who did one
 * was told the whole plan was done.
 *
 * A youth, and an academy trainee with no pack that week, have only the week written for them, never the club's rows or its one-day sessions (Y2,
 * lib/plans/scope-server.ts); the same while it is not known whether they are one.
 * A week before the rule (club-week-from.ts) keeps the plan its story was told by.
 */
export async function planBreakdownFor(db: Db, athleteId: string, weekStart: string, opts: { isStaff: boolean; ownOnly?: boolean }) {
  // Whose week the club's is not (S37): an academy trainee with no pack that week. Not read = the plan is not read.
  const noClubRead = loadNoClubWeek(db as never, [athleteId]);
  noClubRead.catch(() => {});
  const [{ data: rowsRaw, error }, own, youth] = await Promise.all([
    db.from('weekly_plans').select('parsed_workouts, status, created_at, athlete_id')
      .eq('coach_id', COACH_ID).or(planRowsFilter(athleteId)).eq('week_start_date', weekStart),
    ownPlanRowsCount(athleteId),
    youthPlanReader(athleteId),
  ]);
  if (error) throw new Error(`plan read failed: ${error.message}`);
  const noClub = (clubWeekRuleOn(weekStart) && youth !== false) || (await noClubRead)(athleteId, weekStart);
  const rows = rowsForReader(withoutDraftsFor(withoutOwnRows(rowsRaw, own), opts.isStaff, !noClub), athleteId, noClub);
  // For staff that can be a week written by hand: its club days are the published ones (lib/plans/by-hand.ts).
  const plan = await pickedOneByHand(db, pickPlan(rows, athleteId), weekStart);
  if (opts.ownOnly && !plan?.athlete_id) return null;
  const dayWorkouts = opts.ownOnly || noClub ? [] : await daySessionWorkouts(weekStart, athleteId);
  const lane = plan && (!plan.athlete_id || inOwnWeek(plan)) ? (await groupNumberForAthlete(db as never, athleteId, weekStart)) as Lane : null;
  return breakdownForLane(plan, lane, dayWorkouts);
}

/**
 * The plan week read against the plan, for somebody who may have joined in the middle of it: the days before they
 * joined (lib/athletes/joined) are neither planned nor missed. One they did run on is theirs all the same, as in the app
 * (Core/Club/MyWeek.swift): done, in the count and in the target.
 */
export function planWeekSince(joined: string | null, planWeek: string, plan: Parameters<typeof lastWeekSummary>[0], dayKm: number[], dayRuns: Parameters<typeof lastWeekSummary>[2]): LastWeekSummary {
  if (!joined || joined <= planWeek) return lastWeekSummary(plan, dayKm, dayRuns);
  const since = (d: number) => addDays(planWeek, d) >= joined;
  const sum = lastWeekSummary(plan?.filter((x) => since(x.dayOfWeek) || dayKm[x.dayOfWeek] > 0), dayKm, dayRuns);
  // A short run on an earlier day is a run, not a day they missed.
  return { ...sum, days: sum.days.map((x) => ({ ...x, missed: x.missed && since(x.dayOfWeek) })) };
}

/** The Israeli wall clock of the story week's last moment that counts: now on Saturday, else Saturday night. */
function wallFor(w: StoryWindow, now: Date): number {
  const sat = Date.parse(`${w.weekEnd}T23:59:59Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour === '24' ? 0 : parts.hour), Number(parts.minute), Number(parts.second));
  return Math.min(wall, sat);
}

/**
 * What one "new record" notification says: which distance, its time, and the run. The month's story reads them too (lib/month-story).
 * The time is in the title (newRecordCopy); the body has only how much faster it was, which is never read as the time. Two records in
 * one run have no time in the title: null.
 */
export function recordOf(r: { url: string | null; title_he: string | null }): (StoryRecord & { bucket: string; activityId: string | null }) | null {
  const p = parseRecordUrl(r.url);
  if (!p) return null;
  const m = /(\d+:\d{2}(?::\d{2})?)/.exec(r.title_he || '');
  return {
    bucket: p.bucket, activityId: p.activityId, label: BUCKET_LABEL[p.bucket] ?? p.bucket,
    seconds: m ? m[1].split(':').map(Number).reduce((s, x) => s * 60 + x, 0) : null,
  };
}

async function recordsIn(db: Db, athleteId: string, w: StoryWindow): Promise<StoryRecord[]> {
  const { data } = await db.from('scheduled_notifications').select('url, title_he, last_sent_at')
    .eq('audience_id', athleteId).eq('kind', 'record')
    .gte('last_sent_at', `${w.weekStart}T00:00:00`).lt('last_sent_at', `${addDays(w.weekEnd, 1)}T06:00:00`);
  const seen = new Set<string>();
  const out: StoryRecord[] = [];
  for (const r of (data || []) as Array<{ url: string | null; title_he: string | null }>) {
    const p = recordOf(r);
    if (!p || seen.has(p.bucket)) continue;
    seen.add(p.bucket);
    out.push({ label: p.label, seconds: p.seconds });
  }
  return out;
}

async function qualityFor(db: Db, athleteId: string, ranDays: string[]): Promise<StoryQuality | null> {
  // Only the days they ran, and the cheap plan lookup first: the full session (every
  // runner's laps that morning) is read for the one day that was a quality morning.
  // The published week only. A plan that could not be read leaves this part out, and says so in the log.
  const only: PublishedOnly = { published: true, weeks: new Map() };
  const plans = await Promise.all(ranDays.map((d) => loadQualityWorkout(db as never, d, only)
    .catch((err) => { noteSwallowed('week-story.quality', err); return null; })));
  for (const [i, date] of ranDays.entries()) {
    if (!plans[i]) continue;
    let session;
    try { session = await loadQualitySession(db as never, date, only); } catch (err) { noteSwallowed('week-story.quality', err); continue; }
    if (!session.workout) continue;
    const mine = runnersOf(session.runs).find((r) => r.run.athleteId === athleteId);
    if (!mine) continue;
    const parsed = parseParts(mine.run.laps);
    const main = mainSet(parsed.parts);
    if (!main || !main.reps.length) continue;
    // Only a set the plan asked for: a run's 1 km auto-laps parse as a set too.
    const tgt = mine.run.pack ? targetFor(main, session.plan[mine.run.pack]) : null;
    if (!tgt?.paces.length) continue;
    const goal = tgt.paces.reduce((a, b) => a + b, 0) / tgt.paces.length;
    return {
      label: partLabel(main), day: weekdayOf(date),
      reps: main.reps.map((r) => Math.round(r.p)), target: tgt.paces.map(Math.round), vs: Math.round(main.p - goal),
    };
  }
  return null;
}

/** The week's long run as the plan set it, against the km they ran that day. */
export async function longFor(db: Db, athleteId: string, plan: Awaited<ReturnType<typeof planBreakdownFor>>, w: StoryWindow, runs: RunActivityRow[]): Promise<StoryLong | null> {
  const sessions = (plan?.sessions || []).filter((x) => !x.optional);
  const ses = sessions.find((x) => x.type === 'long_run') ?? null;
  if (!ses) return null;
  const band = planKmPaces(ses.steps || []);
  if (!band.length) return null;
  const date = addDays(w.weekStart, ses.dayOfWeek);
  const run = runs.filter((r) => r.start_time.slice(0, 10) === date).sort((a, b) => b.distance - a.distance)[0];
  if (!run?.id) return null;
  const { data } = await db.from('athlete_activities').select('splits, laps, route_preview').eq('id', run.id).maybeSingle();
  const row = data as { splits?: unknown; laps?: unknown; route_preview?: unknown } | null;
  const full = displaySplits(row?.splits, row?.laps).filter((k) => k.distance >= 900 && k.averagePace > 0).map((k) => Math.round(k.averagePace));
  const pairs = pairKm(full, band);
  if (pairs.length < 5) return null;
  const kms = pairs.map((k) => ({ ...k, mark: markKm(k.p, [k.lo, k.hi]) }));
  // Every slide can be shared: with the switch on, the line is cut before it is thinned.
  const line = await loadPictureLine(db, [{ id: run.id, athleteId }]);
  const route = thumbLine(line ? line(run.id, toRoute(row?.route_preview)) : row?.route_preview);
  return { day: ses.dayOfWeek, km: Math.round(run.distance / 100) / 10, name: ses.name, kms, onPlan: kms.filter((k) => k.mark === 'on').length, ...(route.length >= 2 ? { route } : {}), ...(line ? { routeCut: { run: run.id } } : {}) };
}

/** A stored line as the collage's thumbnail: at most 60 points. */
function thumbLine(stored: unknown): Array<[number, number]> {
  const pts = Array.isArray(stored) ? (stored as Array<{ lat?: number; lng?: number }>) : [];
  const step = Math.max(1, Math.ceil(pts.length / 60));
  return pts.filter((_, i) => i % step === 0 || i === pts.length - 1)
    .filter((q) => typeof q?.lat === 'number' && typeof q?.lng === 'number').map((q) => [Math.round(q.lat! * 1e5) / 1e5, Math.round(q.lng! * 1e5) / 1e5] as [number, number]);
}

/**
 * The long run's line as a picture may draw it now, asked just before one is sent: the story may play from a saved copy.
 * `{}` = the switch is off. No line: the run is not this runner's, is an under-21's, or could not be read.
 */
export async function weekPictureLine(db: Db, athleteId: string, runId: string | null): Promise<{ routeCut?: true; route?: Array<[number, number]> }> {
  const line = await loadPictureLine(db, runId ? [{ id: runId, athleteId }] : []);
  if (!line) return {};
  if (!runId) return { routeCut: true };
  const [{ data }, youth] = await Promise.all([
    db.from('athlete_activities').select('route_preview').eq('id', runId).eq('athlete_id', athleteId).maybeSingle(),
    youthAthleteIds(db as never),
  ]);
  if (youth.failed || youth.ids.has(athleteId)) return { routeCut: true };
  const route = thumbLine(line(runId, toRoute((data as { route_preview?: unknown } | null)?.route_preview)));
  return { routeCut: true, ...(route.length >= 2 ? { route } : {}) };
}

/**
 * The week by the numbers a watch keeps, this week and last: run time-weighted average HR,
 * climb, Garmin training load (only when every run has one — a partial sum would read as
 * a drop), and the nights' sleep and resting HR (only with 3+ nights, else it is one night).
 */
const AVG_MIN_NIGHTS = 3;
async function weekStats(db: Db, athleteId: string, w: StoryWindow): Promise<{ now: WeekMore; last: WeekMore | null }> {
  const lastStart = addDays(w.weekStart, -7);
  const end = addDays(w.weekEnd, 1);
  const [acts, { data: nights }] = await Promise.all([
    fetchAllRows<RunActivityRow & { average_hr: number | null; elevation_gain: number | null; training_effect: { load?: number } | null }>((a, b) => db.from('athlete_activities')
      .select(`${runCols}, average_hr, elevation_gain, training_effect`).eq('athlete_id', athleteId)
      .gte('start_time', `${lastStart}T00:00:00`).lt('start_time', `${end}T00:00:00`).order('start_time').order('id').range(a, b)),
    db.from('athlete_wellness').select('date, sleep_seconds, resting_hr').eq('athlete_id', athleteId).gte('date', lastStart).lt('date', end),
  ]);
  const runs = filterQualifyingRuns(acts);
  const night = (nights || []) as Array<{ date: string; sleep_seconds: number | null; resting_hr: number | null }>;
  const of = (from: string, to: string): WeekMore => {
    const r = runs.filter((x) => x.start_time.slice(0, 10) >= from && x.start_time.slice(0, 10) < to);
    const withHr = r.filter((x) => (x.average_hr ?? 0) > 0);
    const hrT = withHr.reduce((t, x) => t + x.duration, 0);
    const loads = r.map((x) => Number(x.training_effect?.load));
    const n = night.filter((x) => x.date >= from && x.date < to);
    const sl = n.map((x) => x.sleep_seconds).filter((v): v is number => (v ?? 0) > 0);
    const rh = n.map((x) => x.resting_hr).filter((v): v is number => (v ?? 0) > 0);
    const avg = (v: number[]) => Math.round(v.reduce((t, x) => t + x, 0) / v.length);
    return {
      km: Math.round(r.reduce((t, x) => t + x.distance, 0) / 100) / 10,
      seconds: r.reduce((t, x) => t + x.duration, 0),
      runs: r.length,
      hr: hrT > 0 ? Math.round(withHr.reduce((t, x) => t + x.average_hr! * x.duration, 0) / hrT) : null,
      elev: r.some((x) => x.elevation_gain != null) ? Math.round(r.reduce((t, x) => t + (x.elevation_gain || 0), 0)) : null,
      load: r.length && loads.every((v) => v > 0) ? Math.round(loads.reduce((t, x) => t + x, 0)) : null,
      sleep: sl.length >= AVG_MIN_NIGHTS ? avg(sl) : null,
      rhr: rh.length >= AVG_MIN_NIGHTS ? avg(rh) : null,
    };
  };
  const last = of(lastStart, w.weekStart);
  return { now: of(w.weekStart, end), last: last.runs || last.sleep || last.rhr ? last : null };
}

/** The club's layout for the weekly story; before migration 170 there is no column, and that is the default. */
async function layoutFor(db: Db): Promise<StoryLayout> {
  try {
    const { data, error } = await db.from('story_feature_settings').select('*').eq('feature', 'weekly').maybeSingle();
    if (error) return cleanLayout(null);
    return cleanLayout((data as { layout?: unknown } | null)?.layout);
  } catch { return cleanLayout(null); }
}

/**
 * Their place in their pack by km, this week and last, as the home's pack card counts it. Only for a week that started
 * with them in the pack they are in today, and among today's pack-mates who were in it then: a week before a move has
 * no place here (the old pack's names are not shown), and the week before is compared only when it was this pack's too.
 * The moves unread: today's pack, as before.
 */
async function packFor(db: Db, athleteId: string, w: StoryWindow): Promise<StoryPack | null> {
  const { data: me } = await db.from('athletes').select('group_id').eq('id', athleteId).maybeSingle();
  const groupId = (me as { group_id?: string | null } | null)?.group_id;
  if (!groupId) return null;
  const [{ data: g }, { data: members }] = await Promise.all([
    db.from('groups').select('name').eq('id', groupId).maybeSingle(),
    db.from('athletes').select('id, name, avatar_url').eq('coach_id', COACH_ID).eq('group_id', groupId).eq('status', 'active'),
  ]);
  // Pack-mates as the story's owner may see them: no test account on a real runner's card, and
  // a test account (App Review) sees only its demo group — never a real member's name or face.
  const { sees } = await callerVisibility(db as never, { athleteId, isStaff: false });
  const visible = ((members || []) as Array<{ id: string; name: string | null; avatar_url: string | null }>).filter((p) => sees(p.id));
  if (visible.length < 2) return null;
  const moves = await loadPackMoves(db as never, visible.map((p) => p.id));
  const inPack = (id: string, date: string) => moves.groupOn({ id, group_id: groupId }, date) === groupId;
  const people = visible.filter((p) => inPack(p.id, w.weekStart));
  if (people.length < 2 || !inPack(athleteId, w.weekStart)) return null;
  const ids = people.map((p) => p.id);
  const lastStart = addDays(w.weekStart, -7);
  const acts = await fetchAllRows<RunActivityRow & { athlete_id: string }>((a, b) => db.from('athlete_activities')
    .select(`athlete_id, ${runCols}`).in('athlete_id', ids)
    .gte('start_time', `${lastStart}T00:00:00`).lt('start_time', `${addDays(w.weekEnd, 1)}T00:00:00`)
    .order('start_time').order('id').range(a, b));
  const runs = filterQualifyingRuns(acts);
  const km = (from: string, to: string) => {
    const m = new Map<string, number>(ids.map((id) => [id, 0]));
    for (const r of runs) {
      const day = r.start_time.slice(0, 10);
      if (day >= from && day <= to) m.set(r.athlete_id, (m.get(r.athlete_id) || 0) + r.distance / 1000);
    }
    return m;
  };
  const now = km(w.weekStart, w.weekEnd);
  const before = km(lastStart, addDays(w.weekStart, -1));
  const order = (m: Map<string, number>) => [...m.entries()].filter(([, k]) => k > 0).sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const rankNow = order(now);
  const rankBefore = order(before).filter((id) => inPack(id, lastStart));
  const at = rankNow.indexOf(athleteId);
  if (at < 0) return null;
  const was = rankBefore.indexOf(athleteId);
  const byId = new Map(people.map((p) => [p.id, p]));
  // The top three and me, as the mockup shows them.
  const shown = [...new Set([...rankNow.slice(0, 3), athleteId])];
  return {
    name: (g as { name?: string } | null)?.name || '',
    rank: at + 1,
    of: rankNow.length,
    lastRank: was >= 0 ? was + 1 : null,
    top: shown.map((id) => ({
      name: (byId.get(id)?.name || '').trim().split(/\s+/)[0],
      km: Math.round((now.get(id) || 0) * 10) / 10,
      me: id === athleteId,
      avatarUrl: byId.get(id)?.avatar_url ?? null,
    })).sort((a, b) => b.km - a.km),
  };
}

/**
 * The whole club in the week: km, runners, records and marathons. The same for everyone,
 * so a warm server reads it once every ten minutes rather than once per member.
 */
const clubMemo = new Map<string, { at: number; club: Promise<StoryClub> }>();
export function clubWeek(db: Db, w: StoryWindow): Promise<StoryClub> {
  const hit = clubMemo.get(w.weekEnd);
  if (hit && Date.now() - hit.at < 600_000) return hit.club;
  const club = readClubWeek(db, w);
  clubMemo.set(w.weekEnd, { at: Date.now(), club });
  club.catch(() => clubMemo.delete(w.weekEnd));
  return club;
}

async function readClubWeek(db: Db, w: StoryWindow): Promise<StoryClub> {
  const { data: members, error } = await db.from('athletes').select('id').eq('coach_id', COACH_ID).eq('status', 'active');
  // Not read is not a club of nobody: that was 0 km for everyone, kept for ten minutes. An error is not kept.
  if (error) throw new Error(`club members read failed: ${error.message}`);
  const ids = ((members || []) as Array<{ id: string }>).map((m) => m.id);
  const acts = ids.length ? await fetchAllRows<RunActivityRow & { athlete_id: string }>((a, b) => db.from('athlete_activities')
    .select(`athlete_id, ${runCols}`).in('athlete_id', ids)
    .gte('start_time', `${w.weekStart}T00:00:00`).lt('start_time', `${addDays(w.weekEnd, 1)}T00:00:00`)
    .order('start_time').order('id').range(a, b)) : [];
  const runs = filterQualifyingRuns(acts);
  const { count: records, error: recordsError } = await db.from('scheduled_notifications').select('id', { count: 'exact', head: true })
    .eq('kind', 'record').gte('last_sent_at', `${w.weekStart}T00:00:00`).lt('last_sent_at', `${addDays(w.weekEnd, 1)}T06:00:00`);
  // Nor is it a week with no records: the club's post would lose its line of them.
  if (recordsError) throw new Error(`club records read failed: ${recordsError.message}`);
  return {
    km: Math.round(runs.reduce((s, r) => s + r.distance, 0) / 1000),
    runners: new Set(runs.map((r) => r.athlete_id)).size,
    records: records ?? 0,
    marathons: runs.filter((r) => r.distance >= 42_000).length,
  };
}

interface StoryWeekScore { plannedCount?: number; avgScore?: number | null }

async function academyFor(db: Db, athleteId: string, w: StoryWindow, activityIds: string[]): Promise<StoryAcademy | null> {
  const [{ computeAcademyWeekAdherence }, { loadBoardMarks }] = await Promise.all([
    import('@/lib/academy/report'), import('@/lib/academy/board-server'),
  ]);
  const [adh, marks, next] = await Promise.all([
    computeAcademyWeekAdherence({ weekStart: w.weekStart, onlyAthleteId: athleteId }).catch(() => null),
    loadBoardMarks(db as never, { athleteId, weekStart: w.weekStart, weekEnd: w.weekEnd, activityIds }).catch(() => null),
    planBreakdownFor(db, athleteId, addDays(w.weekStart, 7), { ownOnly: true, isStaff: STORY_READER_IS_STAFF }).catch(() => null),
  ]);
  const row = (adh as { athletes?: Array<{ athleteId?: string; week?: StoryWeekScore & { all?: StoryWeekScore } }> } | null)?.athletes?.[0];
  const comments = marks ? [...marks.commentsByDate.values()].reduce((s, n) => s + n, 0) : 0;
  const sessions = next?.sessions?.filter((s) => !s.optional).length ?? 0;
  // A week with nothing planned has no score: its average is 0 of 0, and would read as a plan nobody followed.
  // Over both workouts of a day that has two, as the weekly report scores the same week.
  const scored = row?.week?.all ?? row?.week;
  const graded = scored?.plannedCount ? scored.avgScore : null;
  return { comments, score: graded != null ? Math.round(graded * 100) : null, nextSessions: sessions, ...nextWeekKm(next) };
}

/**
 * The name to greet them by: the Hebrew one set for their birthday story when there is
 * one (athletes.name is Latin only), else their first name.
 */
async function greetName(db: Db, athleteId: string, latin: string | null): Promise<string> {
  const { data } = await db.from('app_settings').select('value').like('key', `birthday_year:${athleteId}:%`)
    .order('key', { ascending: false }).limit(1);
  try {
    const shown = (JSON.parse((data?.[0] as { value?: string } | undefined)?.value || '{}') as { displayName?: string }).displayName?.trim();
    if (shown) return shown;
  } catch { /* a broken config is no name */ }
  return (latin || '').trim().split(/\s+/)[0];
}

export async function loadWeekStory(db: Db, athleteId: string, today: string, hour: number, now = new Date()): Promise<WeekStory | null> {
  const w = storyWindow(today, hour);
  if (!w) return null;
  // The athlete row and the ten weeks of runs are independent: one round trip, not two
  // (task 309). The runs are discarded unread when the athlete is not in the club.
  const actsRead = runsBetween(db, athleteId, addDays(w.weekStart, -70), addDays(w.weekEnd, 1));
  actsRead.catch(() => {});
  const { data: a } = await db.from('athletes').select('id, name, is_academy, notification_prefs, approved_at, created_at')
    .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  const athlete = a as { name: string | null; is_academy: boolean | null; notification_prefs: Record<string, unknown> | null; approved_at?: string | null; created_at?: string | null } | null;
  if (!athlete) return null;

  const acts = await actsRead;
  const pw = buildPlanWeek(filterQualifyingRuns(acts), wallFor(w, now));
  if (!pw.runs) return null;
  const lastKm = pw.lastDays.reduce((s, k) => s + k, 0);
  const full = pw.weeks.slice(0, -1).map((x) => x.km);
  const biggest = full.length && pw.km > Math.max(...full) ? full.length + 1 : 0;

  const planP = planBreakdownFor(db, athleteId, w.weekStart, { isStaff: STORY_READER_IS_STAFF }).catch(() => null);
  const weekRuns = filterQualifyingRuns(acts).filter((r) => r.start_time.slice(0, 10) >= w.weekStart);
  const [name, plan, records, quality, pack, club, academy, long, layout, more] = await Promise.all([
    greetName(db, athleteId, athlete.name),
    planP,
    recordsIn(db, athleteId, w),
    qualityFor(db, athleteId, pw.days.map((k, i) => (k > 0 ? addDays(w.weekStart, i) : null)).filter((d): d is string => !!d)).catch(() => null),
    athlete.is_academy ? Promise.resolve(null) : packFor(db, athleteId, w).catch(() => null),
    clubWeek(db, w).catch(() => null),
    athlete.is_academy ? academyFor(db, athleteId, w, pw.dayRuns.flat().map((r) => r.id).filter((id): id is string => !!id)).catch(() => null) : Promise.resolve(null),
    planP.then((p) => longFor(db, athleteId, p, w, weekRuns)).catch(() => null),
    layoutFor(db),
    weekStats(db, athleteId, w).catch(() => undefined),
  ]);

  // Y5: a U21 youth's long run carries no route trace in their story (no map for anyone). Fails closed.
  if (long?.route) {
    const youth = await youthAthleteIds(db as never);
    if (youth.failed || youth.ids.has(athleteId)) delete long.route;
  }
  const sum = planWeekSince(joinedOn(athlete), w.weekStart, plan?.dailyDistances, pw.days, pw.dayRuns);
  const prefs = (athlete.notification_prefs?.weekStory || {}) as { hidePack?: boolean };
  const mine = memberChoices(prefs, w.weekEnd);
  const workouts = [quality?.reps.length ? 'quality' : null, long ? 'long' : null].filter(Boolean) as WorkoutPick[];
  return {
    athleteId,
    name,
    window: w,
    numbers: {
      km: Math.round(pw.km * 10) / 10,
      runs: pw.runs,
      seconds: pw.seconds,
      dayKm: pw.days.map((k) => Math.round(k * 10) / 10),
      lastWeekKm: lastKm > 0 ? Math.round(lastKm * 10) / 10 : null,
      planShare: sum.plannedKm > 0 ? Math.min(1.5, pw.km / sum.plannedKm) : null,
      sessionsDone: sum.sessionsPlanned ? sum.sessionsDone : null,
      sessionsPlanned: sum.sessionsPlanned || null,
      records: records.map((r) => ({ label: r.label, seconds: r.seconds ?? 0, previous: null })),
      packRank: pack ? { rank: pack.rank, of: pack.of, lastRank: pack.lastRank } : null,
    },
    plannedKm: sum.plannedKm > 0 ? sum.days.map((d) => d.planned) : null,
    missed: sum.days.map((d) => d.missed),
    biggestInWeeks: biggest,
    weeksKm: pw.weeks.map((x) => x.km),
    ...(more ? { more } : {}),
    quality,
    pack,
    club,
    academy,
    hidePack: prefs.hidePack === true,
    long,
    workouts,
    workout: pickWorkout({ available: workouts, club: layout.workout, member: mine.workout }),
    layout,
    theme: pickTheme(layout.theme, mine.theme),
    mine,
  };
}

export { DAY_MS };

/** A split this close to 1000 m is a whole kilometre (Garmin's auto-lap lands a few metres off). */
const WHOLE_KM_M = 980;

/** The fastest whole kilometre per run, from its stored splits/laps (`displaySplits`). Never throws. */
export async function fastestKmByActivity(db: Db, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const { data, error } = await db.from('athlete_activities').select('id, splits, laps').in('id', ids);
  if (error) return out;
  for (const row of (data || []) as Array<{ id: string; splits: unknown; laps: unknown }>) {
    const best = fastestWholeKm(row.splits, row.laps);
    if (best != null) out.set(row.id, best);
  }
  return out;
}

export function fastestWholeKm(splits: unknown, laps: unknown): number | null {
  let best: number | null = null;
  for (const k of displaySplits(splits, laps)) {
    if (k.distance < WHOLE_KM_M || !(k.duration > 0)) continue;
    // Normalised to exactly 1 km so a 1004 m auto-lap doesn't read 1–2 s slow.
    const secPerKm = k.duration / (k.distance / 1000);
    if (best == null || secPerKm < best) best = secPerKm;
  }
  return best == null ? null : Math.round(best);
}

/**
 * GET /api/week-story?mode=summary — the b25 weekly summary card (lib/week-story/summary.ts).
 * Monday–Sunday km, the plan share against the plan week that contains that Monday, and the
 * same records / pack / highlight readings the story uses, so the two never disagree on those.
 */
export async function loadWeekSummary(db: Db, athleteId: string, w: SummaryWindow): Promise<WeekSummary | null> {
  const { data: a, error } = await db.from('athletes').select('id, is_academy, approved_at, created_at')
    .eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error; // null is "did not run that week"
  if (!a) return null;
  const planWeek = planWeekOfSummary(w);
  // Eight weeks back for "biggest in N weeks", and from the plan week's Sunday for the share.
  const acts = filterQualifyingRuns(await runsBetween(db, athleteId, addDays(w.weekStart, -7 * 8), addDays(w.weekEnd, 1)));
  const runsRaw: SummaryRun[] = acts.map((r) => ({ day: r.start_time.slice(0, 10), km: r.distance / 1000, seconds: r.duration ?? 0 }));
  if (!runsRaw.some((r) => r.day >= w.weekStart && r.day <= w.weekEnd)) return null;
  // The week's fastest whole km (task 158) needs splits/laps, read for the week's runs only.
  const fastest = await fastestKmByActivity(db, acts
    .filter((r) => r.id && r.start_time.slice(0, 10) >= w.weekStart && r.start_time.slice(0, 10) <= w.weekEnd)
    .map((r) => r.id as string)).catch(() => new Map<string, number>());
  const runs: SummaryRun[] = runsRaw.map((r, i) => {
    const id = acts[i].id;
    return id && fastest.has(id) ? { ...r, fastestKmSeconds: fastest.get(id)! } : r;
  });
  const storyW: StoryWindow = { weekStart: w.weekStart, weekEnd: w.weekEnd };
  const [breakdown, records, pack] = await Promise.all([
    planBreakdownFor(db, athleteId, planWeek, { isStaff: STORY_READER_IS_STAFF }).catch(() => null),
    recordsIn(db, athleteId, storyW).catch(() => []),
    (a as { is_academy?: boolean | null }).is_academy ? Promise.resolve(null) : packFor(db, athleteId, storyW).catch(() => null),
  ]);
  let plan: SummaryPlan | null = null;
  if (breakdown?.dailyDistances?.length) {
    const days = Array.from({ length: 7 }, (_, d) => addDays(planWeek, d));
    const dayRuns = days.map((day) => acts.filter((r) => r.start_time.slice(0, 10) === day)
      .map((r) => ({ id: r.id ?? null, km: r.distance / 1000, seconds: r.duration ?? 0, start: r.start_time })));
    const sum = planWeekSince(joinedOn(a), planWeek, breakdown.dailyDistances, dayRuns.map((rs) => rs.reduce((s, r) => s + r.km, 0)), dayRuns);
    plan = {
      plannedKm: sum.plannedKm, km: sum.km, sessionsPlanned: sum.sessionsPlanned, sessionsDone: sum.sessionsDone,
      missed: sum.days.filter((d) => d.missed).map((d) => ({ dayOfWeek: d.dayOfWeek, plannedKm: d.planned })),
      hasDistances: planHasDistances(breakdown.sessions),
    };
  }
  return buildWeekSummary({
    window: w,
    runs,
    plan,
    records: records.map((r) => ({ label: r.label, seconds: r.seconds ?? 0, previous: null })),
    packRank: pack ? { rank: pack.rank, of: pack.of, lastRank: pack.lastRank } : null,
  });
}
