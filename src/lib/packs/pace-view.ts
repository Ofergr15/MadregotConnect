/**
 * The pack at the top of the feed (switch `pack_pace_view`, off): who of the pack ran the day's workout and how, by name.
 * docs/contracts/pack-pace-view.md has the shape and who is left out.
 *
 * This is the one place where a member reads how a teammate did against the plan, so:
 *  - nothing here measures a run: the paces are the feed's own (`loadFeedPlanVerdicts`), and every rule about who hides what is
 *    asked of the module that owns it;
 *  - whatever cannot be read throws. Nobody is shown because a read failed;
 *  - whoever may not be named is a part of one number with everybody else who has nothing to show, and the answer never says why.
 */
import { flattenPlannedSteps } from '@/lib/academy/segments';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { keptCopies, type TwinCandidate } from '@/lib/academy/twins';
import { outOn } from '@/lib/athletes/away-server';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { PACK_MIN_MEMBERS } from '@/lib/club/pack-week';
import { COACH_ID } from '@/lib/constants';
import { DAY_SESSION_SECOND_FEATURE } from '@/lib/day-session/second';
import { daySessionWorkouts } from '@/lib/day-session/week-merge';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { visibleToViewer, type AudienceRow } from '@/lib/feed/audience';
import { isMarked, readOnlyMeRuns } from '@/lib/feed/only-me';
import { loadFeedPlanVerdicts, plannedFacts, type PackRead, type VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import { loadAttendedLanes, loadPackLanes } from '@/lib/groups/pack-history';
import { loadPackLane, PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { clubPacks, isMember } from '@/lib/groups/pack-manage-right';
import { dayStatus, packWeekWorkouts, planDays } from '@/lib/packs/leader-status';
import { hasStoredPace, isByPack } from '@/lib/packs/pace-owner';
import { paceRangeOf } from '@/lib/packs/pace-range';
import { whoHidResult } from '@/lib/packs/result-hidden';
import { pickPlanned, resolveRanLane } from '@/lib/plan-execution/ran-lane';
import { readRunMatches } from '@/lib/plan-execution/run-match';
import { isOptionalWorkout } from '@/lib/plans/normalize-plan';
import { isNotRun } from '@/lib/plans/run-of-day';
import { classifyWorkout, type WorkoutType } from '@/lib/plans/session-summary';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import { hidesPace } from '@/lib/records/board';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { onEasyWeek } from '@/lib/watch/easy-hold';
import { UUID_RE } from '@/lib/watch/http';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

type Db = ReturnType<typeof createServerClient>;

/** Fewer people than this with a pace (or with repeats), and there are no names and no groups. The designers' guess: change it here alone. */
export const MIN_WITH_PACE = 6;
/** The same for whoever ran all of a workout that says nothing about pace, and for the kilometres together: the number every pack figure goes by. */
export const MIN_SHOWN = PACK_MIN_MEMBERS;
/** From here on the difference is "this or more". */
export const MOST_SEC = 30;
/** Today and the six days before it. */
export const DAYS_BACK = 6;
/** Ids go into the address of a read. */
const IDS_PER_READ = 100;

export type Kind = 'steady' | 'repeats' | 'distance';
export interface PackPerson { athleteId: string; name: string; avatarUrl: string | null }
/** `people` is without the caller, `count` is with them. */
export interface Group<P = PackPerson> { count: number; includesYou: boolean; people: P[] }
export type OffPerson = PackPerson & { sec: number; orMore: boolean };
export interface Steady { inRange: Group; faster: Group<OffPerson>; slower: Group<OffPerson>; noPace: number }
export interface Repeats { inRangeByRepeat: number[]; watches: number; groups: Array<{ inRange: number } & Group>; noRepeats: number }
export interface Distance { km: number | null; full: Group | null; less: number | null }
export interface PackDay { date: string; name: string | null; type: WorkoutType }
export interface CardWorkout {
  name: string | null; type: WorkoutType; kind: Kind; km: number | null;
  target: { minSec: number; maxSec: number } | null; repeats: { count: number; metres: number | null } | null;
}
export interface You {
  ran: boolean;
  seenAs: 'name' | 'number' | 'none' | null;
  result: { group: 'inRange' | 'faster' | 'slower'; sec: number; paceSec: number } | { inRange: number; of: number } | { full: boolean } | null;
  hide: { activityId: string; hidden: boolean; always: boolean } | null;
}
export type PaceView =
  | { state: 'rest'; date: string; last: PackDay | null; next: PackDay | null }
  | { state: 'before'; date: string; workout: CardWorkout; last: PackDay | null; next: PackDay | null }
  | {
    state: 'ran'; date: string; asOf: string; workout: CardWorkout; size: number; ran: number; notYet: number; range: number | null;
    steady: Steady | null; repeats: Repeats | null; distance: Distance | null; you: You; cheer: { people: number; given: number };
  };

/** The club's row alone. Not read throws: that is not "off", and it is not "on". */
export async function paceViewOn(db: Db): Promise<boolean> {
  const { rows, failed } = await readClubEnablementRows(['pack_pace_view'], db);
  if (failed) throw new Error('pack_pace_view was not read');
  return resolveClubScope('pack_pace_view', rows ?? []);
}

async function inParts<T>(ids: string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const parts = Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, i) => ids.slice(i * IDS_PER_READ, (i + 1) * IDS_PER_READ));
  return (await Promise.all(parts.map(read))).flat();
}

interface RosterRow {
  id: string; name: string | null; avatar_url: string | null; status: string | null; approved: boolean | null; is_youth: boolean | null; default_hidden_fields: unknown;
}

/** Everybody the pack counts: approved, active, not a test account. Who may be shown is asked later. */
async function rosterOf(db: Db, packId: string): Promise<RosterRow[]> {
  const [rows, testIds] = await Promise.all([
    fetchAllRows<RosterRow>((from, to) => db.from('athletes').select('id, name, avatar_url, status, approved, is_youth, default_hidden_fields')
      .eq('coach_id', COACH_ID).eq('group_id', packId).order('id').range(from, to)),
    testAccountIds(db, { orThrow: true }),
  ]);
  return rows.filter((a) => isMember(a) && (a.status ?? 'active') === 'active' && !testIds.has(a.id));
}

/** `adults`: who may be named. `inFeed`: whose runs the feed may show this caller (lib/youth/world), so the numbers have them. */
export type Entry = { ok: true; roster: RosterRow[]; adults: Set<string>; inFeed: Set<string> } | { ok: false; code: 'not_member' | 'not_open' };

/**
 * May this person open this pack's page? Their own pack of today, one of the club's packs 1-3, and surely 21 or more. The same for
 * staff: what they see elsewhere stays as it is, and here they are a member like the others. Only the numbers follow their own feed.
 */
export async function paceViewEntry(db: Db, packId: string, caller: { athleteId: string | null; isStaff: boolean }): Promise<Entry> {
  const callerId = caller.athleteId;
  if (!callerId) return { ok: false, code: 'not_member' };
  // The app asks about a pack called "none" to learn whether the switch is on. Not an id at all: the same answer, and nothing is read.
  if (!UUID_RE.test(packId)) return { ok: false, code: 'not_member' };
  // Packs first: an id that is not one of them gets the answer of any other pack.
  // The roster is read beside them, and its error is thrown only to whoever asked about a real pack.
  const rosterRead = rosterOf(db, packId);
  rosterRead.catch(() => {});
  if (!(await clubPacks(db)).some((p) => p.id === packId)) return { ok: false, code: 'not_member' };
  const roster = await rosterRead;
  if (!roster.some((r) => r.id === callerId)) return { ok: false, code: 'not_member' };
  const adults = new Set(await inParts(roster.map((r) => r.id), async (ids) => [...await surelyNotU21(db, ids)]));
  const inFeed = new Set(roster.filter((r) => adults.has(r.id) || caller.isStaff || r.is_youth !== true).map((r) => r.id));
  return adults.has(callerId) ? { ok: true, roster, adults, inFeed } : { ok: false, code: 'not_open' };
}

/**
 * The people this caller blocked, as in the feed (lib/moderation/blocks), but not read throws. Not those who blocked the caller: the
 * feed goes on showing them, so a name that is missing only here would tell of the block. The error's code alone says "no such table".
 */
async function blockedBy(db: Db, callerId: string): Promise<Set<string>> {
  const { data, error } = await db.from('athlete_blocks').select('blocked_athlete_id').eq('blocker_athlete_id', callerId);
  if (error && !isMissingTable(error)) throw error;
  return new Set(((data ?? []) as Array<{ blocked_athlete_id: string }>).map((r) => r.blocked_athlete_id));
}

/** Whoever does not run the pack's week: a week of their own was written, or they are on an easy one. */
async function onAnotherWeek(db: Db, ids: string[], weekStart: string, date: string): Promise<Set<string>> {
  const [easy, own] = await Promise.all([
    onEasyWeek(db, ids, date, { sure: true }),
    inParts(ids, async (part) => {
      const { data, error } = await db.from('weekly_plans').select('athlete_id').in('athlete_id', part).eq('week_start_date', weekStart);
      if (error) throw error;
      return (data ?? []) as Array<{ athlete_id: string }>;
    }),
  ]);
  return new Set([...easy, ...own.map((r) => r.athlete_id)]);
}

type RunRow = VerdictActivityRow & TwinCandidate & { athlete_id: string };
type CardRow = AudienceRow & { id: string; activity_id: string; deleted_at: string | null; payload: Record<string, unknown> | null };

/** The day's runs. `start_time` holds the runner's own clock, so the date part is their day. */
function runsOn(db: Db, ids: string[], date: string): Promise<RunRow[]> {
  return inParts(ids, (part) => fetchAllRows<RunRow>((from, to) => db.from('athlete_activities')
    .select('id, athlete_id, activity_type, start_time, distance, duration, moving_duration, average_pace, laps, source')
    .in('athlete_id', part).in('activity_type', PR_RUN_TYPES)
    .gte('start_time', `${date}T00:00:00Z`).lt('start_time', `${addDaysToDateStr(date, 1)}T00:00:00Z`)
    .order('start_time').order('id').range(from, to) as unknown as PromiseLike<{ data: RunRow[] | null; error: unknown }>));
}

/**
 * The day's runs of the pack as this caller finds them in the feed, and who may not be named. For the card and for the cheer alike.
 *  - `runs`: a teammate of the pack sees them in the feed, copies of a recording left out. Whoever this caller does not find there, or blocked, has none here.
 *  - `countOnly`: the count follows the feed, and that is all there is about them here: no name.
 *  - `unnamed`: one run of the day (or its copy) that is "only me", hides its pace or was hidden from the pack takes the person's whole day out of the
 *    names: a part of a workout would be shown as the whole of it.
 */
async function dayInFeed(db: Db, packId: string, date: string, callerId: string, entry: Extract<Entry, { ok: true }>) {
  // Side by side: a blocked person's runs are dropped here, before anything is asked about them.
  const [blocked, found] = await Promise.all([blockedBy(db, callerId), runsOn(db, entry.roster.filter((r) => entry.inFeed.has(r.id)).map((r) => r.id), date)]);
  const all = found.filter((r) => !blocked.has(r.athlete_id));
  const copies = keptCopies(all);
  const [marks, hid, cards] = all.length ? await Promise.all([
    readOnlyMeRuns(db, [...new Set(all.map((r) => r.athlete_id))]),
    whoHidResult(db, all),
    inParts(all.map((r) => r.id), (part) => fetchAllRows<CardRow>((from, to) => db.from('feed_items')
      .select('id, activity_id, payload, visibility, author_athlete_id, deleted_at').in('activity_id', part).order('id').range(from, to))),
  ]) : [new Map(), new Set<string>(), []];
  if (!marks) throw new Error('only-me marks were not read');
  const cardsOf = new Map<string, CardRow[]>();
  for (const c of cards) cardsOf.set(c.activity_id, [...(cardsOf.get(c.activity_id) ?? []), c]);
  // As any teammate of the pack: for the caller too, whose row is the one the others get.
  const teammate = { athleteId: null, groupId: packId, isStaff: false };
  const countOnly = new Set(all.map((r) => r.athlete_id).filter((id) => !entry.adults.has(id)));
  const unnamed = new Set<string>([...hid, ...countOnly]);
  const hidPace = new Set<string>();
  /** run → its card in the feed */
  const cardOf = new Map<string, string>();
  const closed = new Set<string>();
  for (const r of all) {
    const mine = cardsOf.get(r.id) ?? [];
    const kept = copies.get(r.id) ?? r.id;
    if (isMarked(marks.get(r.athlete_id), r.id, r.start_time) || mine.some((c) => c.visibility === 'private')) { unnamed.add(r.athlete_id); closed.add(kept); }
    const noPace = mine.filter((c) => hasStoredPace(c.payload));
    if (noPace.length) unnamed.add(r.athlete_id);
    // Hidden with the result alone: showing the result again shows it too.
    if (noPace.some((c) => !isByPack(c.payload))) hidPace.add(r.athlete_id);
    const card = mine.find((c) => !c.deleted_at && !c.payload?.circleOnly && visibleToViewer(c, teammate));
    if (card && (r.id === kept || !cardOf.has(kept))) cardOf.set(kept, card.id);
  }
  const own = all.filter((r) => !copies.has(r.id));
  return { all, copies, own, runs: own.filter((r) => cardOf.has(r.id) && !closed.has(r.id)), cardOf, countOnly, unnamed, hid, hidPace };
}
type Day = Awaited<ReturnType<typeof dayInFeed>>;

const km = (r: { distance?: number | null }) => Number(r.distance) || 0;
const longest = <R extends { distance?: number | null }>(runs: R[]): R | undefined => [...runs].sort((a, b) => km(b) - km(a))[0];
const byPerson = (runs: RunRow[]) => {
  const out = new Map<string, RunRow[]>();
  for (const r of runs) out.set(r.athlete_id, [...(out.get(r.athlete_id) ?? []), r]);
  return out;
};

/** One card for each person in the day's runs but the caller, everybody who is counted: what "cheer the pack" cheers. */
const cardsToCheer = (day: Day, callerId: string): Array<{ athleteId: string; itemId: string }> =>
  [...byPerson(day.runs)].filter(([id]) => id !== callerId).map(([athleteId, runs]) => ({ athleteId, itemId: day.cardOf.get(longest(runs)!.id)! }));

/** Of these cards, those the caller already cheered. Not read throws. */
export async function cheeredBy(db: Db, callerId: string, itemIds: string[]): Promise<Set<string>> {
  const rows = await inParts(itemIds, async (part) => {
    const { data, error } = await db.from('feed_likes').select('feed_item_id').eq('athlete_id', callerId).in('feed_item_id', part);
    if (error) throw error;
    return (data ?? []) as Array<{ feed_item_id: string }>;
  });
  return new Set(rows.map((r) => r.feed_item_id));
}

/** The cards that the cheer goes to on that day. None on a day with no workout: the card shows no runs then. */
export async function packCheerCards(db: Db, packId: string, date: string, callerId: string, entry: Extract<Entry, { ok: true }>) {
  const { workouts } = await weekWithDays(db, date, packId, callerId);
  return workoutOf(workouts, date) ? cardsToCheer(await dayInFeed(db, packId, date, callerId, entry), callerId) : [];
}

/** A workout nobody is measured on by pace: a long run, and an easy one that is a single stretch. */
const noPaceToSay = (w: ParsedWorkout, type: WorkoutType): boolean =>
  type === 'long_run' || (type === 'easy' && flattenPlannedSteps(w).length <= 1);


interface Shape { card: CardWorkout; /** the places of the repeats among the plan's steps, in the order they are run */ at: number[]; steps: number }

/** Which of the three layouts, and what it is about. Exported for tests. */
export function shapeOf(workout: ParsedWorkout, type: WorkoutType, oneDay = false): Shape {
  const segs = flattenPlannedSteps(workout);
  const plain = { name: workout.workoutName || workout.name || null, type, km: plannedFacts(workout).plannedKm };
  const none: Shape = { card: { ...plain, kind: 'distance', target: null, repeats: null }, at: [], steps: segs.length };
  // The grading does not know one-day sessions, so nothing is said about the pace in one.
  if (oneDay || noPaceToSay(workout, type)) return none;
  const placesOf = new Map<WorkoutStep, number[]>();
  let place = 0;
  const walk = (list: WorkoutStep[]) => {
    for (const s of list) {
      if (s.repeatCount && s.repeatSteps?.length) for (let i = 0; i < s.repeatCount; i += 1) walk(s.repeatSteps);
      else { placesOf.set(s, [...(placesOf.get(s) ?? []), place]); place += 1; }
    }
  };
  walk(workout.steps ?? []);
  const metres = (i: number) => segs[i].distanceM || ((segs[i].durationSec || 0) * 1000) / (segs[i].paceMin || 300);
  const work = [...placesOf].filter(([s]) => s.type === 'interval' || s.type === 'active')
    .map(([, at]) => ({ at, size: metres(at[0]) * at.length })).sort((a, b) => b.size - a.size);
  const [main, second] = work;
  const seg = main && segs[main.at[0]];
  const min = seg?.paceMin || seg?.paceMax, max = seg?.paceMax || seg?.paceMin;
  // Two sets of one size at two paces: no saying which one is "the repeats".
  if (!seg?.graded || !min || !max || (main.at.length > 1 && second?.at.length > 1 && second.size === main.size)) return none;
  const target = { minSec: min, maxSec: max };
  if (main.at.length < 2) return { card: { ...plain, kind: 'steady', target, repeats: null }, at: [], steps: segs.length };
  return { card: { ...plain, kind: 'repeats', target, repeats: { count: main.at.length, metres: seg.distanceM ?? null } }, at: main.at, steps: segs.length };
}

/** The pack's published week, with the published one-day sessions on the days it leaves empty, as in the caller's own week. */
async function weekWithDays(db: Db, date: string, packId: string, callerId: string): Promise<{ weekStart: string; published: boolean; workouts: ParsedWorkout[]; oneDay: ReadonlySet<ParsedWorkout> }> {
  const [{ weekStart, published, workouts }, days] = await Promise.all([packWeekWorkouts(db, date, packId), daySessionWorkouts(planWeekStartOf(date), callerId)]);
  const added = days.filter((d) => !workouts.some((w) => w.dayOfWeek === d.dayOfWeek));
  // Which of two sessions is this pack's hangs on a switch that is "off" there when it was not read.
  if (added.length && (await readClubEnablementRows([DAY_SESSION_SECOND_FEATURE], db)).failed) throw new Error('day_session_second was not read');
  return { weekStart, published, workouts: [...workouts, ...added], oneDay: new Set(added) };
}

const dowOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** The day's workout: the first run that is asked of everybody. */
function workoutOf(workouts: ParsedWorkout[], date: string): { workout: ParsedWorkout; type: WorkoutType } | null {
  const workout = workouts.find((w) => w.dayOfWeek === dowOf(date) && !isNotRun(w) && !isOptionalWorkout(w));
  const type = workout ? classifyWorkout(workout) : 'rest';
  return workout && type !== 'rest' ? { workout, type } : null;
}

/** The pack's last workout before the day and the first one after it, in the published weeks: this one, the one before and the one after. */
async function around(db: Db, packId: string, date: string, callerId: string, thisWeek: ParsedWorkout[]): Promise<{ last: PackDay | null; next: PackDay | null }> {
  const [before, after] = await Promise.all([-7, 7].map((d) => weekWithDays(db, addDaysToDateStr(date, d), packId, callerId)));
  const first = addDaysToDateStr(planWeekStartOf(date), -7);
  const days = Array.from({ length: 21 }, (_, i): PackDay | null => {
    const day = addDaysToDateStr(first, i);
    const found = workoutOf([before.workouts, thisWeek, after.workouts][Math.floor(i / 7)], day);
    return found ? { date: day, name: found.workout.workoutName || found.workout.name || null, type: found.type } : null;
  }).filter((d): d is PackDay => !!d);
  return { last: days.filter((d) => d.date < date).at(-1) ?? null, next: days.find((d) => d.date > date) ?? null };
}

/** How a person did, whichever layout it is. */
type Result = { sec: number; paceSec: number } | { inRange: boolean[] } | { full: boolean };
const inRangeOf = (sec: number, range: number): 'inRange' | 'faster' | 'slower' => (Math.abs(sec) <= range ? 'inRange' : sec < 0 ? 'faster' : 'slower');

/** `entry` = paceViewEntry said yes. Anything that was not read throws. Null: the club's week is not out and nothing is set for that day, so nobody said it is a rest day. */
export async function loadPaceView(db: Db, packId: string, date: string, callerId: string, entry: Extract<Entry, { ok: true }>): Promise<PaceView | null> {
  // The runs of the day wait for nothing in the week. On a rest day nobody looks at them, nor at their error.
  const dayRead = dayInFeed(db, packId, date, callerId, entry);
  dayRead.catch(() => {});
  const { weekStart, published, workouts, oneDay } = await weekWithDays(db, date, packId, callerId);
  const found = workoutOf(workouts, date);
  if (!found && !published) return null;
  if (!found) return { state: 'rest', date, ...await around(db, packId, date, callerId, workouts) };
  const { workout } = found;
  const shape = shapeOf(workout, found.type, oneDay.has(workout));
  const { kind } = shape.card;

  const day = await dayRead;
  const ran = byPerson(day.runs);
  const mine = day.own.filter((r) => r.athlete_id === callerId);
  if (!ran.size && !mine.length) return { state: 'before', date, workout: shape.card, ...await around(db, packId, date, callerId, workouts) };

  const ids = [...new Set([...ran.keys(), callerId])].filter((id) => !day.countOnly.has(id));
  const cards = cardsToCheer(day, callerId);
  const [lane, elsewhere, optedOut, awayThen, awayNow, matches, laneOn, ranges, given, attended] = await Promise.all([
    loadPackLane(db, packId), onAnotherWeek(db, ids, weekStart, date),
    inParts(ids, async (part) => [...await leaderboardOptOutIds(db, part)]).then((l) => new Set(l)), outOn(db, ids, date), outOn(db, ids, israelToday()),
    inParts(day.all.map((r) => r.id), async (part) => [...await readRunMatches(db, part)]).then((l) => new Map(l)),
    inParts(ids, async (part) => { const of = await loadPackLanes(db, part); return part.map((id) => [id, of(id, date)] as const); }).then((l) => new Map(l)),
    paceRangeOf(db, packId, date), cheeredBy(db, callerId, cards.map((c) => c.itemId)),
    // In the other two layouts the grading reads them itself.
    kind === 'distance' ? inParts(ids, async (part) => { const of = await loadAttendedLanes(db, part, [date], { orThrow: true }); return part.map((id) => [id, of(id, date)] as const); }).then((l) => new Map(l)) : new Map<string, null>(),
  ]);
  if (!lane) throw new PackLaneUnknownError(packId);
  if (!awayThen || !awayNow) throw new Error('who is on a break was not read');
  for (const [copy, kept] of day.copies) if (!matches.has(kept) && matches.has(copy)) matches.set(kept, matches.get(copy)!);
  const roster = new Map(entry.roster.map((r) => [r.id, r]));
  const always = (id: string) => hidesPace(roster.get(id)?.default_hidden_fields);
  const named = [...ran.keys()].filter((id) => !!roster.get(id)?.name && !always(id) && !day.unnamed.has(id)
    && !elsewhere.has(id) && !optedOut.has(id) && !awayThen.has(id) && !awayNow.has(id));

  // Read for whoever may be named, and for the caller, who gets their own result whatever the others see.
  const runsFor = new Map(named.map((id) => [id, ran.get(id)!]));
  if (!runsFor.has(callerId) && !elsewhere.has(callerId)) runsFor.set(callerId, mine);
  // A run matched to another day's workout was not this one.
  const ofWorkout = [...runsFor.values()].flat().filter((r) => pickPlanned(workouts, dowOf(date), matches.get(r.id)?.workoutKey) === workout);
  const range = kind === 'distance' ? null : ranges[kind];
  // The feed's own rule (ran-lane): by hand, evidence saved on the run, a leader's mark; then the pack that was saved, then the one they are in.
  const laneOf = (r: RunRow) => {
    const m = matches.get(r.id);
    return resolveRanLane({
      override: m?.ranLane, stored: m ? { lane: m.resolvedLane, source: m.laneSource } : null, attended: attended.get(r.athlete_id),
      assigned: m?.resolvedLane ?? laneOn.get(r.athlete_id)!, plannedFor: () => undefined,
    }).lane;
  };
  const results = kind === 'distance'
    ? ranAll(ofWorkout, date, planDays(weekStart, workouts)[dowOf(date)].asked, (r) => laneOf(r) === lane.lane)
    : await paces(db, ofWorkout, day.copies, lane.lane, shape, range!);

  const people = named.filter((id) => results.has(id)).map((id) => ({ id, result: results.get(id)!, who: { athleteId: id, name: roster.get(id)!.name as string, avatarUrl: roster.get(id)!.avatar_url } }))
    .sort((a, b) => a.who.name.localeCompare(b.who.name, 'he') || (a.id < b.id ? -1 : 1));
  const group = <P>(list: typeof people, as: (p: (typeof people)[number]) => P): Group<P> =>
    ({ count: list.length, includesYou: list.some((p) => p.id === callerId), people: list.filter((p) => p.id !== callerId).map(as) });
  const who = (p: (typeof people)[number]) => p.who;

  let steady: Steady | null = null, repeats: Repeats | null = null, distance: Distance | null = null;
  if (kind === 'steady' && people.length >= MIN_WITH_PACE) {
    const secOf = (p: (typeof people)[number]) => (p.result as { sec: number }).sec;
    const of = (g: 'inRange' | 'faster' | 'slower') => people.filter((p) => inRangeOf(secOf(p), range!) === g);
    // From here on nobody has more than MOST_SEC, so the order says nothing about those who do. The sort keeps the names' order among equals.
    const off = (g: 'faster' | 'slower') => {
      const made = group(of(g), (p): OffPerson => { const sec = secOf(p), orMore = Math.abs(sec) >= MOST_SEC; return { ...p.who, sec: orMore ? Math.sign(sec) * MOST_SEC : sec, orMore }; });
      return { ...made, people: made.people.sort((a, b) => Math.abs(a.sec) - Math.abs(b.sec)) };
    };
    steady = { inRange: group(of('inRange'), who), faster: off('faster'), slower: off('slower'), noPace: ran.size - people.length };
  } else if (kind === 'repeats' && people.length >= MIN_WITH_PACE) {
    const inOf = (p: (typeof people)[number]) => (p.result as { inRange: boolean[] }).inRange;
    const count = (p: (typeof people)[number]) => inOf(p).filter(Boolean).length;
    repeats = {
      inRangeByRepeat: shape.at.map((_, i) => people.filter((p) => inOf(p)[i]).length), watches: people.length,
      groups: [...new Set(people.map(count))].sort((a, b) => b - a).map((n) => ({ inRange: n, ...group(people.filter((p) => count(p) === n), who) })),
      noRepeats: ran.size - people.length,
    };
  } else if (kind === 'distance') {
    const full = people.filter((p) => (p.result as { full: boolean }).full);
    const enough = full.length >= MIN_SHOWN;
    // Every run in the sum is in this caller's feed with its distance, which nothing there hides: the sum opens nobody's.
    const metres = day.runs.reduce((sum, r) => sum + km(r), 0);
    distance = { km: ran.size >= MIN_SHOWN ? Math.round(metres / 1000) : null, full: enough ? group(full, who) : null, less: enough ? ran.size - full.length : null };
  }

  const inNames = kind === 'distance' ? !!distance?.full?.includesYou : !!(steady || repeats) && people.some((p) => p.id === callerId);
  const own = results.get(callerId);
  const toHide = longest(ran.get(callerId) ?? []) ?? longest(mine);
  const you: You = {
    ran: !!mine.length,
    seenAs: !mine.length ? null : inNames ? 'name' : ran.has(callerId) ? 'number' : 'none',
    result: !own ? null : 'sec' in own ? { group: inRangeOf(own.sec, range!), ...own } : 'inRange' in own ? { inRange: own.inRange.filter(Boolean).length, of: own.inRange.length } : own,
    hide: toHide ? { activityId: toHide.id, hidden: day.hid.has(callerId), always: always(callerId) || day.hidPace.has(callerId) } : null,
  };
  const size = entry.roster.length;
  return {
    state: 'ran', date, asOf: new Date().toISOString(), workout: shape.card, size, ran: ran.size, notYet: size - ran.size, range,
    steady, repeats, distance, you, cheer: { people: cards.length, given: given.size },
  };
}

/** Did they run all that the day asks for? The rule of a runner's own week (plans/day-outcome). */
function ranAll(runs: RunRow[], date: string, asked: ReturnType<typeof planDays>[number]['asked'], withPack: (r: RunRow) => boolean): Map<string, Result> {
  return new Map([...byPerson(runs.filter(withPack))].map(([id, theirs]) => [id, {
    full: dayStatus(asked, date, date, theirs.map((r) => ({ id: r.id, date, distance: km(r), duration: Number(r.duration) || 0, movingDuration: null }))) === 'done',
  }]));
}

/** The pace of the main part, or which repeats were in range, off the feed's own grading. Nobody without one is in here. */
async function paces(db: Db, runs: RunRow[], copies: Map<string, string>, lane: number, shape: Shape, range: number): Promise<Map<string, Result>> {
  const read: PackRead = new Map();
  const lanes = new Map<string, number | undefined>();
  for (let i = 0; i < runs.length; i += IDS_PER_READ) {
    // Graded as for staff, who may ask about anybody; what comes back goes no further than this function.
    const part = await loadFeedPlanVerdicts(db, runs.slice(i, i + IDS_PER_READ), { athleteId: null, isStaff: true }, undefined, copies, true, read);
    for (const [id, v] of part) lanes.set(id, v.matchedLane);
  }
  const out = new Map<string, Result>();
  for (const [id, theirs] of byPerson(runs)) {
    // Run with another pack: that pack's target, not this one's.
    for (const r of [...theirs].filter((x) => lanes.get(x.id) === lane).sort((a, b) => km(b) - km(a))) {
      const { main, steps } = read.get(r.id) ?? { main: null, steps: null };
      if (shape.card.kind === 'steady' && main) {
        out.set(id, { sec: main.paceSec < main.min ? main.paceSec - main.min : Math.max(0, main.paceSec - main.max), paceSec: main.paceSec });
      } else if (shape.card.kind === 'repeats' && steps?.length === shape.steps && shape.at.some((at) => steps[at].actualPace)) {
        // Faster than the target is in range: in repeats only the slow side is asked about.
        out.set(id, { inRange: shape.at.map((at) => { const s = steps[at]; return !!s.actualPace && !!s.plannedPaceMax && Math.round(s.actualPace) <= s.plannedPaceMax + range; }) });
      } else continue;
      break;
    }
  }
  return out;
}
