/**
 * The pack's evening map: where the pack ran this evening, on one map, and under it who ran (switch `native_pack_evening_map`, off).
 * Contract and proof: design/patrick/EVENING-MAP-PROOF.md (ops-plan). What is drawn of a run: lines.ts.
 *
 * Three tables (migration 469, service role only):
 *  - evening_map_people   who was named on an evening's map. No place in it; a deletion does not take it away. Until the next evening.
 *  - evening_map_lines    a run that is on the map: already cut and coarse. Until the next evening.
 *  - evening_map_squares  the squares of 200 m that each runner's holes are around (lines.ts). 90 days after their last use.
 *
 * It is made ONCE an evening, by the tick (api/cron/tick) at PUBLISH_AT, of what the server has by then. No request makes it. Before
 * it: nothing. After it nobody and nothing is added. A name can go. When one of the drawn runs is hidden or deleted, when its runner
 * leaves, or when a viewer and one of them blocked each other, ALL the lines go: with the others left in place, two answers compared
 * would show that one person's line.
 *
 * A run has a line only when it is known to have gone on from start to end (steady.ts).
 * Whoever is not known to be 21 is left out, name and line. Anything not read throws: the route then answers 503 with no name.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { keptCopies, areTwins, TWIN_START_MS, type TwinCandidate } from '@/lib/academy/twins';
import { isRunType } from '@/lib/activities/sport';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { withoutText } from '@/lib/cron/stages';
import { areaCutOn, loadHiddenPlaces } from '@/lib/privacy/hidden-areas';
import { haversineM, type LatLng } from '@/lib/privacy/route-ends';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelDateTime } from '@/lib/survey-reminders';
import { addDaysToDateStr } from '@/lib/utils';
import {
  EVENING_MIN, MIN_LINE_KM, ONE_PLACE_M, capLines, drawn, holeOf, lengthOf, mixed, nearLine, partsOf, pickSquare, rowsNear, squareKey, type Pair, type Square,
} from './lines';
import { isSteady, type Trace } from './steady';
import { FROM_HOUR, LINES_TABLE, PEOPLE_TABLE, SQUARES_TABLE, eveningAt, forget, type Evening } from './store';

type Db = SupabaseClient;

export const EVENING_MAP_FEATURE = 'native_pack_evening_map' as const;

/** Whole recordings are read for at most this many people of a pack; the others are names. */
const PEOPLE_MAX = 60;
/** No new pack is begun after this long in one tick; the next tick goes on. */
const TICK_MS = 15_000;
const RECORDINGS_PER_READ = 10;
const IDS_PER_READ = 100;

const inParts = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

interface MemberRow {
  id: string; name: string | null; avatar_url: string | null; approved: boolean | null;
  birth_date?: string | null; is_youth?: boolean | null; role?: string | null; extra_roles?: string[] | null;
}

/** Known to be 21 or over. Not known is no. */
const isGrown = (m: MemberRow, today: string) =>
  m.role !== 'u21' && !(m.extra_roles ?? []).includes('u21') && /^\d{4}-\d{2}-\d{2}/.test(m.birth_date ?? '') && !isUnder21(m, today);

async function readAthletes(db: Db, only: { pack: string } | { id: string }): Promise<MemberRow[]> {
  const read = (cols: string) => {
    const q = db.from('athletes').select(cols);
    return ('id' in only ? q.eq('id', only.id) : q.eq('coach_id', COACH_ID).eq('status', 'active').eq('group_id', only.pack)).order('id').limit(1000);
  };
  const cols = 'id, name, avatar_url, approved, birth_date, role, extra_roles';
  let res = await read(`${cols}, is_youth`);
  if (isMissingColumn(res.error, 'is_youth')) res = await read(cols); // before migration 414: nobody is marked
  if (res.error) throw res.error;
  return (res.data ?? []) as unknown as MemberRow[];
}

/** The pack's active, approved members. */
const readMembers = async (db: Db, packId: string) => (await readAthletes(db, { pack: packId })).filter((m) => m.approved !== false);

interface RunRow extends TwinCandidate { athlete_id: string; activity_type: string | null; created_at: string | null; strava_private?: boolean | null }

const wallMs = (r: { start_time: string }) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(r.start_time) ? r.start_time : `${r.start_time}Z`);

/**
 * The evening's runs of these people, without the ones marked "only me", the ones whose post was deleted, and any copy of those.
 * A run that is only for a pack counts when its post carries THIS pack (it is stamped when the run comes in). Another one, or none: the
 * runner is out, name and all.
 * Read a quarter of an hour wider than the evening: a hidden run from 15:55 can have a copy that says 16:02.
 */
async function readRuns(db: Db, packId: string, ids: string[], date: string): Promise<RunRow[]> {
  if (!ids.length) return [];
  const next = addDaysToDateStr(date, 1);
  const read = (cols: string) => fetchAllRows<RunRow>((from, to) => db.from('athlete_activities').select(cols)
    .in('athlete_id', ids).gte('start_time', `${date}T15:45:00Z`).lte('start_time', `${next}T00:15:00Z`)
    .order('id').range(from, to) as unknown as PromiseLike<{ data: RunRow[] | null; error: unknown }>);
  const cols = 'id, athlete_id, start_time, distance, duration, activity_type, source, created_at';
  const all = await read(`${cols}, strava_private`).catch((err: unknown) => {
    if (isMissingColumn(err, 'strava_private')) return read(cols); // before migration 463
    throw err;
  });
  const out = new Set(all.filter((r) => r.strava_private === true).map((r) => r.id));
  const cards = await Promise.all(inParts(all.map((r) => r.id), IDS_PER_READ).map(async (part) => {
    const { data, error } = await db.from('feed_items').select('activity_id, visibility, group_id, deleted_at').in('activity_id', part);
    if (error) throw error;
    return (data ?? []) as Array<{ activity_id: string; visibility: string | null; group_id: string | null; deleted_at: string | null }>;
  }));
  for (const c of cards.flat()) if (c.visibility === 'private' || c.deleted_at) out.add(c.activity_id);
  const otherPack = new Set(cards.flat().filter((c) => c.visibility === 'group' && c.group_id !== packId).map((c) => c.activity_id));
  const outside = new Set(all.filter((r) => otherPack.has(r.id)).map((r) => r.athlete_id));
  const hidden = all.filter((r) => out.has(r.id));
  const copyOfHidden = (r: RunRow) => hidden.some((h) => h.athlete_id === r.athlete_id && (areTwins(h, r) || Math.abs(wallMs(h) - wallMs(r)) <= TWIN_START_MS));
  const [first, end] = [Date.parse(`${date}T${FROM_HOUR}:00:00Z`), Date.parse(`${next}T00:00:00Z`)];
  return all.filter((r) => !out.has(r.id) && !outside.has(r.athlete_id) && !copyOfHidden(r) && wallMs(r) >= first && wallMs(r) < end && isRunType(r.activity_type) && Number(r.distance) > 0);
}

/** Who blocked this viewer, and whom they blocked. */
async function readBlocks(db: Db, viewerId: string | null): Promise<Set<string>> {
  if (!viewerId) return new Set();
  const [mine, theirs] = await Promise.all([
    db.from('athlete_blocks').select('blocked_athlete_id').eq('blocker_athlete_id', viewerId),
    db.from('athlete_blocks').select('blocker_athlete_id').eq('blocked_athlete_id', viewerId),
  ]);
  for (const { error } of [mine, theirs]) if (error && !isMissingTable(error)) throw error; // before migration 203: no blocks
  return new Set([
    ...((mine.data ?? []) as Array<{ blocked_athlete_id: string }>).map((r) => r.blocked_athlete_id),
    ...((theirs.data ?? []) as Array<{ blocker_athlete_id: string }>).map((r) => r.blocker_athlete_id),
  ]);
}

interface LineRow { activity_id: string; athlete_id: string; group_size: number; lines: Pair[][] }

async function readLines(db: Db, packId: string, date: string): Promise<LineRow[]> {
  return fetchAllRows<LineRow>((from, to) => db.from(LINES_TABLE).select('activity_id, athlete_id, group_size, lines')
    .eq('pack_id', packId).eq('evening', date).order('activity_id').range(from, to));
}

interface PersonRow { athlete_id: string; gone: boolean }

async function readPeople(db: Db, packId: string, date: string): Promise<PersonRow[]> {
  return fetchAllRows<PersonRow>((from, to) => db.from(PEOPLE_TABLE).select('athlete_id, gone')
    .eq('pack_id', packId).eq('evening', date).order('athlete_id').range(from, to));
}

const kmOf = (runs: RunRow[]) => Math.round(runs.reduce((sum, r) => sum + Number(r.distance), 0) / 1000);

function byRunner(runs: RunRow[]): Map<string, RunRow[]> {
  const out = new Map<string, RunRow[]>();
  for (const r of runs) out.set(r.athlete_id, [...(out.get(r.athlete_id) ?? []), r]);
  return out;
}

/** The people of a pack who may be on the map: 21 or over, with a name, not a test account. */
async function readGrown(db: Db, packId: string, today: string, members?: MemberRow[], tests?: Set<string>): Promise<Map<string, MemberRow>> {
  const [list, test] = await Promise.all([members ?? readMembers(db, packId), tests ?? testAccountIds(db, { orThrow: true })]);
  return new Map(list.filter((m) => !test.has(m.id) && isGrown(m, today) && m.name?.trim()).map((m) => [m.id, m]));
}

/** Each person's runs that the server had when the map was made. Two recordings of one run are one run. */
function ranBy(runs: RunRow[], evening: Evening): Map<string, RunRow[]> {
  // By time first: a better copy that comes later must not push out the one that is drawn.
  const had = runs.filter((r) => !!r.created_at && Date.parse(r.created_at) <= Date.parse(evening.publishAt));
  const copies = keptCopies(had);
  return byRunner(had.filter((r) => !copies.has(r.id)));
}

/** Is the map open at all: its own switch for the whole club, and the hidden areas, without which there is no map. */
export const eveningMapOn = async (db: Db): Promise<boolean> => (await clubSwitchOn(EVENING_MAP_FEATURE, db as never)) && areaCutOn(db);

/** 21:30 to 21:59: the first tick makes the maps, the others only what a failed read left. */
export const isEveningMapTick = (hour: number, minute: number): boolean => hour === 21 && minute >= 30;

/** The tick's part: this evening's map of every pack that has none yet. Never throws. */
export async function makeEveningMaps(db: Db, now = new Date()): Promise<{ made: number; failed: number }> {
  const out = { made: 0, failed: 0 };
  try {
    if (!(await eveningMapOn(db))) return out; // before anything else is read
    const evening = eveningAt(now);
    if (now.getTime() < Date.parse(evening.publishAt)) return out;
    const { data, error } = await db.from('groups').select('id').eq('coach_id', COACH_ID).order('id').limit(1000);
    if (error) throw error;
    for (const { id } of (data ?? []) as Array<{ id: string }>) {
      if (Date.now() - now.getTime() > TICK_MS) break;
      try {
        if (await publish(db, id, evening)) out.made++;
      } catch (err) {
        if (isMissingTable(err)) return out; // before migration 469
        out.failed++;
        noteSwallowed('evening-map.publish', withoutText(err));
      }
    }
  } catch (err) {
    out.failed++;
    noteSwallowed('evening-map.tick', withoutText(err));
  }
  return out;
}

/** Makes one pack's map, when it has none and enough people ran. Throws when something was not read: nothing was shown yet. */
async function publish(db: Db, packId: string, evening: Evening): Promise<boolean> {
  if ((await readPeople(db, packId, evening.date)).length) return false;
  const grown = await readGrown(db, packId, evening.date);
  if (grown.size < EVENING_MIN) return false;
  const ran = ranBy(await readRuns(db, packId, [...grown.keys()], evening.date), evening);
  if (ran.size < EVENING_MIN) return false;
  // In any pack: somebody who changed packs this evening is not on two maps.
  const on = await fetchAllRows<{ athlete_id: string }>((from, to) => db.from(PEOPLE_TABLE).select('athlete_id')
    .eq('evening', evening.date).in('athlete_id', [...ran.keys()]).order('athlete_id').range(from, to));
  const already = new Set(on.map((r) => r.athlete_id));
  const runners = new Map([...ran].filter(([id]) => !already.has(id)));
  if (runners.size < EVENING_MIN) return false;

  const { rows, squares } = await drawAll(db, packId, evening, runners);
  const must = async (write: PromiseLike<{ error: unknown }>) => { const { error } = await write; if (error) throw error; };
  // The squares first: without them the next evening could cut the same place another way.
  if (squares.length) await must(db.from(SQUARES_TABLE).upsert(squares, { onConflict: 'athlete_id,cell_row,cell_col' }));
  // Then the names, all marked as gone, so no request shows anything yet; the lines; and the names are opened last.
  const names = [...runners.keys()];
  const { error: taken } = await db.from(PEOPLE_TABLE).insert(names.map((id) => ({ athlete_id: id, evening: evening.date, pack_id: packId, gone: true })));
  if ((taken as { code?: string } | null)?.code === '23505') return false; // another tick is at it
  if (taken) throw taken;
  try {
    await must(db.from(LINES_TABLE).delete().eq('pack_id', packId).eq('evening', evening.date));
    if (rows.length) await must(db.from(LINES_TABLE).insert(rows.map((r) => ({ ...r, group_size: rows.length }))));
  } catch (err) {
    // Nothing was shown: the next tick may try again. After the names were opened there is no second try.
    await db.from(PEOPLE_TABLE).delete().eq('pack_id', packId).eq('evening', evening.date);
    throw err;
  }
  await must(db.from(PEOPLE_TABLE).update({ gone: false }).eq('pack_id', packId).eq('evening', evening.date));
  return true;
}

interface Drawing {
  rows: Array<{ activity_id: string; athlete_id: string; pack_id: string; evening: string; lines: Pair[][] }>;
  squares: Array<{ athlete_id: string; cell_row: number; cell_col: number; since: string; used_on: string }>;
}

/** Everybody's lines, or none when fewer than EVENING_MIN people have one. */
async function drawAll(db: Db, packId: string, evening: Evening, runners: Map<string, RunRow[]>): Promise<Drawing> {
  const none: Drawing = { rows: [], squares: [] };
  const long = [...runners].filter(([, runs]) => kmOf(runs) >= MIN_LINE_KM).map(([id]) => id).sort().slice(0, PEOPLE_MAX);
  if (long.length < EVENING_MIN) return none;
  const runs = long.flatMap((id) => runners.get(id)!);
  const recorded = new Map((await Promise.all(inParts(runs.map((r) => r.id), RECORDINGS_PER_READ).map(async (part) => {
    const { data, error } = await db.from('athlete_activities').select('id, gps_points, elapsed_duration').in('id', part);
    if (error) throw error;
    return (data ?? []) as Array<{ id: string; gps_points: unknown; elapsed_duration: unknown }>;
  }))).flat().map((r) => [r.id, { ...partsOf(r.gps_points), elapsed: r.elapsed_duration }] as const));
  const withLine = runs.filter((r) => (recorded.get(r.id)?.points.length ?? 0) > 1);
  // One run that is not known to have gone on without a stop: none of this person's lines (steady.ts).
  const traces = await readTraces(db, withLine.map((r) => r.id));
  const stopped = new Set(withLine.filter((r) => {
    const { points, elapsed } = recorded.get(r.id)!;
    return !isSteady({ distance: r.distance, elapsed, points, trace: traces.get(r.id) });
  }).map((r) => r.athlete_id));
  const lined = withLine.filter((r) => !stopped.has(r.athlete_id));
  if (new Set(lined.map((r) => r.athlete_id)).size < EVENING_MIN) return none;
  const places = await loadHiddenPlaces(db, lined.map((r) => ({
    id: r.id, athleteId: r.athlete_id, points: recorded.get(r.id)!.points, stops: recorded.get(r.id)!.stops,
  })));
  if (!places) throw new Error('hidden areas are off');
  // From here on only the circles: where a place really is decides nothing.
  const near = new Map(lined.map((r) => [r.id, places.of(r.id)?.map((p) => p.circle).filter((c) => nearLine(recorded.get(r.id)!.points, c)) ?? null]));
  let unread = false;

  const { all, own } = await readSquares(db, [...new Set([...near.values()].flatMap((list) => (list ?? []).flatMap(rowsNear)))]);
  // Each new square a millisecond after the one before, so that "the oldest" is the same one next time.
  const born = () => new Date(Date.parse(evening.publishAt) + all.length).toISOString();
  const people: Array<{ id: string; at: Array<{ circle: LatLng; square: Square }>; lines: Map<string, Pair[][]> }> = [];
  for (const id of long) {
    const mine = lined.filter((r) => r.athlete_id === id);
    // One run whose places were not read: none of this person's lines.
    if (!mine.length) continue;
    if (mine.some((r) => !near.get(r.id))) { unread = true; continue; }
    const at = mine.flatMap((r) => near.get(r.id)!).map((circle) => ({ circle, square: pickSquare(circle, own.get(id) ?? new Set(), all, born()) }));
    // Two circles that may be of one place, with two holes: together the holes would say where it is. The later one is not drawn.
    if (people.some((o) => o.at.some((a) => at.some((b) => squareKey(a.square) !== squareKey(b.square) && haversineM(a.circle, b.circle) <= ONE_PLACE_M)))) continue;
    const holes = [...new Map(at.map((a) => [squareKey(a.square), holeOf(a.square)])).values()];
    const lines = new Map(mine.map((r) => [r.id, drawn(recorded.get(r.id)!.parts, holes)] as const).filter(([, l]) => l.length));
    if (lines.size) people.push({ id, at, lines });
  }
  if (people.length < EVENING_MIN) {
    if (unread) throw new Error('hidden areas not read');
    return none;
  }

  // No line may be too long for anybody's kilometres, or its length would say whose it is.
  const most = Math.min(...people.map((p) => kmOf(runners.get(p.id)!))) * 1000;
  const rows = people.flatMap((p) => {
    let left = most;
    return [...p.lines].flatMap(([activityId, whole]) => {
      const lines = capLines(whole, left);
      left -= lines.reduce((sum, l) => sum + lengthOf(l), 0);
      return lines.length ? [{ activity_id: activityId, athlete_id: p.id, pack_id: packId, evening: evening.date, lines: mixed(lines) }] : [];
    });
  });
  const squares = people.flatMap((p) => [...new Map(p.at.map((a) => [squareKey(a.square), a.square])).values()]
    .map((q) => ({ athlete_id: p.id, cell_row: q.row, cell_col: q.col, since: q.since, used_on: evening.date })));
  return { rows, squares };
}

/** The seconds and the metres of these runs. A run with no trace is not in it; not read throws. */
async function readTraces(db: Db, ids: string[]): Promise<Map<string, Trace>> {
  const found = await Promise.all(inParts(ids, RECORDINGS_PER_READ).map(async (part) => {
    const { data, error } = await db.from('activity_streams').select('activity_id, t:series->t, d:series->d').in('activity_id', part);
    if (error) throw error;
    return (data ?? []) as unknown as Array<Trace & { activity_id: string }>;
  }));
  return new Map(found.flat().map(({ activity_id, t, d }) => [activity_id, { t, d }]));
}

/** Everybody's squares in these rows, oldest first, and whose they are. */
async function readSquares(db: Db, rows: number[]): Promise<{ all: Square[]; own: Map<string, Set<string>> }> {
  interface SquareRow { athlete_id: string; cell_row: number; cell_col: number; since: string }
  const found = (await Promise.all(inParts(rows, IDS_PER_READ).map((part) => fetchAllRows<SquareRow>((from, to) => db.from(SQUARES_TABLE)
    .select('athlete_id, cell_row, cell_col, since').in('cell_row', part)
    .order('athlete_id').order('cell_row').order('cell_col').range(from, to))))).flat();
  const own = new Map<string, Set<string>>();
  const all = new Map<string, Square>();
  for (const r of found) {
    const q = { row: r.cell_row, col: r.cell_col, since: new Date(r.since).toISOString() };
    const key = squareKey(q);
    own.set(r.athlete_id, (own.get(r.athlete_id) ?? new Set()).add(key));
    if (!all.has(key) || q.since < all.get(key)!.since) all.set(key, q);
  }
  return { all: [...all.values()].sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.row - b.row || a.col - b.col)), own };
}

export interface EveningMap {
  date: string; packId: string; asOf: string; showUntil: string;
  lines: Array<Array<{ lat: number; lng: number }>>;
  runners: Array<{ name: string; avatarUrl: string | null; km: number | null }>;
}
export type EveningAnswer = { status: 'ok'; map: EveningMap } | { status: 'not_member' } | { status: 'off' };

export interface EveningViewer {
  athleteId: string | null;
  isStaff: boolean;
  /** An admin who looks at the app as this member: nothing is written. */
  lookOnly?: boolean;
}

/** The answer for one viewer, from what is stored. Staff get what a member gets. Throws when something was not read. */
export async function loadEveningMap(db: Db, packId: string, viewer: EveningViewer, now = new Date()): Promise<EveningAnswer> {
  const evening = eveningAt(now);
  const today = israelDateTime(now.toISOString()).date;
  const [members, tests, blocked] = await Promise.all([readMembers(db, packId), testAccountIds(db, { orThrow: true }), readBlocks(db, viewer.athleteId)]);
  let me = members.find((m) => m.id === viewer.athleteId) ?? null;
  if (!me && !viewer.isStaff) return { status: 'not_member' };
  if (!me && viewer.athleteId) me = (await readAthletes(db, { id: viewer.athleteId }))[0] ?? null;
  // Staff too: under 21, no birth date, a test account.
  if (!me || !isGrown(me, today) || tests.has(me.id)) return { status: 'off' };

  const answer = (lines: Pair[][], runners: EveningMap['runners']): EveningAnswer => ({
    status: 'ok',
    map: {
      date: evening.date, packId, asOf: evening.asOf, showUntil: evening.showUntil,
      lines: mixed(lines).map((l) => l.map(([lat, lng]) => ({ lat, lng }))), runners,
    },
  });
  if (now.getTime() < Date.parse(evening.publishAt)) return answer([], []);
  let people: PersonRow[];
  let rows: LineRow[];
  try {
    people = await readPeople(db, packId, evening.date);
    rows = people.length ? await readLines(db, packId, evening.date) : [];
  } catch (err) {
    if (isMissingTable(err)) return answer([], []); // before migration 469: nothing yet
    throw err;
  }
  if (!people.length) return answer([], []);

  const grown = await readGrown(db, packId, today, members, tests);
  const runs = await readRuns(db, packId, people.map((p) => p.athlete_id).filter((id) => grown.has(id)), evening.date);
  const ran = ranBy(runs, evening);
  const live = new Set(runs.map((r) => r.id));
  const left = people.filter((p) => !p.gone && !ran.has(p.athlete_id)).map((p) => p.athlete_id);
  const lost = rows.filter((r) => !live.has(r.activity_id)).map((r) => r.activity_id);
  if (!viewer.lookOnly) {
    if (left.length) await markGone(db, evening.date, left);
    if (lost.length) await forget(db, 'activity_id', lost);
  }

  const shown = new Set(people.filter((p) => !p.gone && ran.has(p.athlete_id) && !blocked.has(p.athlete_id)).map((p) => p.athlete_id));
  if (shown.size < EVENING_MIN) return answer([], []);
  const whole = rows.length > 0 && !lost.length && rows.length === rows[0].group_size && rows.every((r) => shown.has(r.athlete_id));
  return answer(
    whole ? rows.flatMap((r) => r.lines) : [],
    [...shown].map((id) => ({ name: grown.get(id)!.name!.trim(), avatarUrl: grown.get(id)!.avatar_url ?? null, km: kmOf(ran.get(id)!) || null }))
      .sort((a, b) => a.name.localeCompare(b.name, 'he')),
  );
}

/** A name that went does not come back this evening. */
async function markGone(db: Db, date: string, ids: string[]): Promise<void> {
  const { error } = await db.from(PEOPLE_TABLE).update({ gone: true }).eq('evening', date).in('athlete_id', ids);
  if (error) noteSwallowed('evening-map.gone', error);
}
