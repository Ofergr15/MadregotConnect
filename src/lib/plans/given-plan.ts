import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { PLAN_STATUSES } from './plan-status';
import { normalizeParsedWorkouts } from './normalize-plan';
import { notPlannedKey } from './not-planned';
import { isManualPlan } from './scope-server';
import { weeksByHand } from './by-hand';
import { isKept, withoutMarks } from '@/lib/plan-builder/week-version';
import { storedWeekVersion, workoutsOf } from './week-guard';
import { WATCH_RESULTS_KEY, type WatchResultsStore } from '@/lib/week-setup/watch-results';

/**
 * Which `weekly_plans` rows were given to the runner (2026-12-23). `status` alone can't say it:
 *
 *  - `pushed` / `partial` (PLAN_STATUSES): sent;
 *  - a week written by hand (isManualPlan) is stored as `draft` and is the runner's real plan: their own days, and the
 *    club's only as published (by-hand.ts), whatever the row holds;
 *  - a sent week edited in the web planner goes back to `draft` until it is sent again. A version
 *    of it, or of the same week of the same reader when the row was deleted and written again,
 *    says it was sent (weekly_plan_versions). One the coach took back (`unpublished`) says it is
 *    no longer theirs, until the version of a send that STARTED later says it was sent again. Only a
 *    version: a delivery, boards or a send record doesn't keep when its send started, and a send still
 *    running when the week is taken back finishes after it;
 *  - not every sender recorded a version (boards, the whole-week watch send, before 12-23), so with
 *    no version any other trace of a send counts: a delivery, a matched run, boards, a send record.
 *
 * What is left is a draft with no trace of a send, or a week taken back: not the runner's plan.
 * With no take-back, a doubt counts as sent: hiding a week that was sent is worse than showing a draft.
 *
 * "Could not be read" is a third answer, not "no plan": see `unread` in splitGivenPlans.
 */
export interface GivenPlanRow {
  id: string;
  status?: string | null;
  parsed_workouts?: unknown;
  /** Read here when a draft row comes without them. */
  week_start_date?: string;
  athlete_id?: string | null;
}

type Db = ReturnType<typeof createServerClient>;
type Version = {
  id?: string; plan_id: string | null; state: string; week_start?: string; athlete_id?: string | null; published_at?: string | null;
  source?: { takenBackAt?: string; takenBackWeek?: string } | null;
};

/** Given by what the row itself says; `false` = only a trace of a send can still make it so. */
export function givenByRow(row: Pick<GivenPlanRow, 'status' | 'parsed_workouts'>): boolean {
  return (PLAN_STATUSES as readonly string[]).includes(row.status ?? '') || isManualPlan(row);
}

/** The rule. `sentPlanIds` = the `weekly_plans` ids with a trace of a send that was not taken back. */
export function isGivenPlan(row: GivenPlanRow, sentPlanIds: ReadonlySet<string>): boolean {
  return givenByRow(row) || sentPlanIds.has(row.id);
}

const day = (v: unknown) => String(v ?? '').slice(0, 10);
const ms = (v: unknown) => Date.parse(String(v ?? '')) || 0;

/** The versions of this row, or of its week for the same reader. */
const ofRow = (row: GivenPlanRow, versions: Version[]) => versions.filter((v) => String(v.plan_id) === row.id
  || (!!row.week_start_date && row.athlete_id !== undefined && day(v.week_start) === day(row.week_start_date) && (v.athlete_id ?? null) === row.athlete_id));
/** Before the time of a take-back was kept, its publish is the latest time known. */
const backAt = (v: Pick<Version, 'source' | 'published_at'>) => ms(v.source?.takenBackAt ?? v.published_at);
/** Of one week's versions, those of its last take-back. */
export function lastTakenBack<V extends Pick<Version, 'state' | 'source' | 'published_at'>>(versions: V[]): V[] {
  const back = versions.filter((v) => v.state === 'unpublished');
  const last = Math.max(...back.map(backAt));
  return back.filter((v) => backAt(v) === last);
}

/** What the versions say: sent, taken back, or nothing. */
function versionsSay(row: GivenPlanRow, versions: Version[]): 'sent' | 'taken back' | null {
  const mine = ofRow(row, versions);
  if (!mine.length) return null;
  if (mine.some((v) => v.state === 'published')) return 'sent';
  const back = lastTakenBack(mine);
  if (!back.length) return 'sent';
  const lastBack = backAt(back[0]);
  if (mine.some((v) => v.state !== 'unpublished' && ms(v.published_at) > lastBack)) return 'sent';
  return 'taken back';
}

/** Rows whose week or reader the caller did not select get them here. `failed` = they could not be read. */
async function withWeekAndReader(db: Db, rows: GivenPlanRow[]): Promise<{ rows: GivenPlanRow[]; failed: boolean }> {
  if (rows.every((r) => r.week_start_date && r.athlete_id !== undefined)) return { rows, failed: false };
  const { data, error } = await db.from('weekly_plans').select('id, week_start_date, athlete_id').in('id', rows.map((r) => r.id));
  const byId = new Map(((data || []) as Array<{ id: string; week_start_date: string; athlete_id: string | null }>).map((r) => [r.id, r]));
  return { rows: rows.map((r) => ({ ...r, ...(byId.get(r.id) ?? {}) })), failed: !!error };
}

/** The versions of these rows, and of their weeks for the same readers (null = the club). Every page of them. */
async function readVersions(db: Db, rows: GivenPlanRow[]): Promise<Version[]> {
  const read = (narrow: (q: ReturnType<typeof versions>) => ReturnType<typeof versions>) =>
    fetchAllRows<Version>((from, to) => narrow(versions()).order('id').range(from, to));
  const versions = () => db.from('weekly_plan_versions').select('id, plan_id, state, week_start, athlete_id, published_at, source')
    .in('state', ['published', 'superseded', 'unpublished']);
  const known = rows.filter((r) => r.week_start_date && r.athlete_id !== undefined);
  const weeksOf = (rs: GivenPlanRow[]) => [...new Set(rs.map((r) => day(r.week_start_date)))];
  const club = known.filter((r) => !r.athlete_id);
  const own = known.filter((r) => r.athlete_id);
  return (await Promise.all([
    read((q) => q.in('plan_id', rows.map((r) => r.id))),
    club.length ? read((q) => q.in('week_start', weeksOf(club)).is('athlete_id', null)) : [],
    own.length ? read((q) => q.in('week_start', weeksOf(own)).in('athlete_id', [...new Set(own.map((r) => r.athlete_id as string))])) : [],
  ])).flat().filter((v) => !isKept(v)); // a week that was only kept was never sent
}

/** Any trace of a send that is not a version. null = nothing found, and a read failed. */
async function otherTrace(db: Db, row: GivenPlanRow, clubSends: () => Promise<Map<string, number>>): Promise<boolean | null> {
  const club = !row.athlete_id;
  // The boards' images are drawn only when the week is published (api/plans/[planId]/clipboards).
  if (club && /"clipboardImageUrl":"/.test(JSON.stringify(row.parsed_workouts ?? null))) return true;
  const any = (r: { data: unknown[] | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return !!r.data?.length;
  };
  const found = await Promise.allSettled([
    db.from('workout_deliveries').select('plan_id').eq('plan_id', row.id).limit(1).then(any),
    // "Not one of the plan's workouts" (not-planned.ts) is a match row too, and says nothing about a send.
    db.from('activity_plan_matches').select('weekly_plan_id').eq('weekly_plan_id', row.id).not('workout_key', 'like', notPlannedKey('%')).limit(1).then(any),
    ...(club ? [
      // An edit can drop the images from the row; the files stay.
      (async () => any(await db.storage.from('run-chat').list(`weekly-plans/${row.id}`, { limit: 1 })))(),
      // Deliveries go with a deleted row; the week's send record stays. One runner alone can be a trainee's own week.
      clubSends().then((weeks) => (weeks.get(day(row.week_start_date)) ?? 0) > 1),
    ] : []),
  ]);
  if (found.some((f) => f.status === 'fulfilled' && f.value)) return true;
  return found.some((f) => f.status === 'rejected') ? null : false;
}

/** Per week, how many runners got the club's week, or a day of it (lib/week-setup/watch-results). */
async function readClubSends(db: Db): Promise<Map<string, number>> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', WATCH_RESULTS_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  const raw = (data as { value?: unknown } | null)?.value ?? {};
  const store = (typeof raw === 'string' ? JSON.parse(raw) : raw) as WatchResultsStore;
  return new Map(Object.entries(store).map(([week, r]) => [week, new Set([
    ...Object.entries(r?.runners || {}).filter(([, x]) => x.ok || x.had).map(([id]) => id),
    ...Object.entries(r?.days || {}).filter(([, d]) => Object.values(d).some((x) => x.ok)).map(([id]) => id),
  ]).size]));
}

/**
 * Split rows by the rule. Reads only when a row needs it, so the usual week costs no read.
 *
 * `unread`: the versions could not be read, so the week may have been taken back, whatever else says
 * it was sent; or there is none, and another trace could not be read. That is not "no plan": never show or send the row, never put the club's week in its place, and say it could
 * not be loaded (`PlanNotRead`) or try again later. A week written by hand is there when the club's week was not read: the
 * row then holds the runner's own days alone, and those are sure. It is there too when no day in it is surely theirs
 * (`unclear`): then no later try helps, only the club's week being published. `allFailed`: no draft could be read, so it is the read that is down.
 */
export async function splitGivenPlans<T extends GivenPlanRow>(db: Db, rows: T[]): Promise<{ given: T[]; dropped: T[]; unread: T[]; unclear?: T[]; allFailed?: true }> {
  const drafts = rows.filter((r) => !givenByRow(r));
  const hand = rows.filter(isManualPlan);
  if (!drafts.length && !hand.length) return { given: rows, dropped: [], unread: [] };
  const byHand = hand.length ? await weeksByHand(db as never, (await withWeekAndReader(db, hand).catch(() => ({ rows: hand as GivenPlanRow[] }))).rows) : null;
  if (byHand) rows = rows.map((r) => (byHand.has(r.id) ? { ...r, parsed_workouts: byHand.get(r.id)!.parsed } : r));
  const sent = new Set<string>();
  const unread = new Set<string>();
  let why = 'a trace of a send could not be read';
  const failed = (err: unknown) => { why = err instanceof Error ? err.message : String((err as { message?: string } | null)?.message ?? 'error'); return null; };
  const known = !drafts.length ? { rows: [] as GivenPlanRow[], failed: false } : await withWeekAndReader(db, drafts).catch((err) => { failed(err); return { rows: drafts as GivenPlanRow[], failed: true }; });
  const versions = known.rows.length ? await readVersions(db, known.rows).catch(failed) : [] as Version[];
  let sends: Promise<Map<string, number>> | null = null;
  await Promise.all(known.rows.map(async (row) => {
    // Without its week and reader, only the versions of this very row were read: a live one is an answer, no other is.
    const all = versions && (!known.failed || versions.some((v) => v.state === 'published' && String(v.plan_id) === row.id));
    const said = all ? versionsSay(row, versions) : null;
    const was = !all ? null : said ? said === 'sent' : await otherTrace(db, row, () => (sends ??= readClubSends(db)));
    if (was) sent.add(row.id);
    if (was === null) unread.add(row.id);
  }));
  if (unread.size) console.error(`[given-plan] read failed, ${unread.size} draft(s) unread:`, why);
  const out = { given: [] as T[], dropped: [] as T[], unread: [] as T[] };
  for (const row of rows) ((byHand?.get(row.id)?.state ?? 'read') !== 'read' ? out.unread : isGivenPlan(row, sent) ? out.given : unread.has(row.id) ? out.unread : out.dropped).push(row);
  const unclear = out.unread.filter((r) => byHand?.get(r.id)?.state === 'unclear');
  return { ...out, ...(unclear.length ? { unclear } : {}), ...(unread.size && (!versions || (unread.size > 1 && unread.size === drafts.length)) ? { allFailed: true as const } : {}) };
}

/** What is known of a trainee's given week when there is no row to send: see `givenWeekOf`. */
export type NoGivenWeek = 'none' | 'unread' | 'untold';

/**
 * Which row is each trainee's given week, of their own rows of ONE week (newest first, without the weeks written by hand), with the workouts
 * they were given. `none` = no row of theirs was given to them; `unread` = not known, never to be sent. A draft that was never given gives way to
 * an older row that was; a week the coach took back does not, whatever older row was left beside it.
 * A given week whose row is a draft was saved again since (`asPublished`): `untold` = what was published is not kept, never to be sent.
 */
export async function givenWeekOf<T extends GivenPlanRow & { athlete_id: string }>(db: Db, rows: T[]): Promise<Map<string, T | NoGivenWeek>> {
  const { given, unread } = await splitGivenPlans(db, rows);
  const of = new Map<string, T[]>();
  for (const r of rows) of.set(r.athlete_id, [...(of.get(r.athlete_id) ?? []), r]);
  const out = new Map<string, T | NoGivenWeek>();
  const older: Array<{ row: T; next: T | 'unread' }> = [];
  for (const [id, mine] of of) {
    const first = mine.find((r) => given.includes(r) || unread.includes(r));
    const answer = !first ? 'none' : unread.includes(first) ? 'unread' : first;
    if (answer === 'none' || first === mine[0]) out.set(id, answer);
    else older.push({ row: mine[0], next: answer });
  }
  if (older.length) {
    const versions = await readVersions(db, older.map((o) => o.row)).catch(() => null);
    for (const { row, next } of older) out.set(row.athlete_id, !versions ? 'unread' : versionsSay(row, versions) === 'taken back' ? 'none' : next);
  }
  return asPublished(db, rows, out);
}

/**
 * The web planner saves over the row itself, as a draft: the workouts that were published are then in the week's live version alone
 * (weekly_plan_versions, state `published`, every sent write is recorded there). They are taken from it, on the row that version was written to.
 * No one live version, or none with workouts to read (a week sent before versions were kept) = `untold`. A row that holds no workout stays as it
 * is: there is nothing to send from it, and an older week does not come back in its place (an easy week that ended is such a row).
 */
async function asPublished<T extends GivenPlanRow & { athlete_id: string }>(db: Db, rows: T[], of: Map<string, T | NoGivenWeek>): Promise<Map<string, T | NoGivenWeek>> {
  const edited = [...of.values()].filter((r): r is T => typeof r !== 'string' && !givenByRow(r) && workoutsOf(r.parsed_workouts).length > 0);
  if (!edited.length) return of;
  type Live = { plan_id: string | null; athlete_id: string; week_start: string; published_at: string | null; body: unknown };
  const live = await fetchAllRows<Live>((from, to) => db.from('weekly_plan_versions').select('id, plan_id, athlete_id, week_start, published_at, body').eq('state', 'published')
    .in('week_start', [...new Set(edited.map((r) => day(r.week_start_date)))]).in('athlete_id', edited.map((r) => r.athlete_id)).order('id').range(from, to))
    .catch((err) => { console.error('[given-plan] what was published was not read:', errorCode(err)); return null; });
  const out = new Map(of);
  for (const row of edited) {
    const mine = live?.filter((v) => v.athlete_id === row.athlete_id && day(v.week_start) === day(row.week_start_date));
    const body = mine?.length === 1 && mine[0].published_at ? mine[0].body : null;
    const at = mine?.length === 1 ? rows.find((r) => r.id === mine[0].plan_id && r.athlete_id === row.athlete_id) ?? row : row;
    out.set(row.athlete_id, !mine ? 'unread' : givenByRow(at) ? at
      : Array.isArray((body as { workouts?: unknown } | null)?.workouts) ? { ...at, parsed_workouts: body } : 'untold');
  }
  return out;
}

/** A stored week's version, as it is and as it would be written today: a repair rule added since is no change by somebody. */
/** Without the marks: a week that was taken back and then marked is still that week. */
const weekForms = (stored: unknown) => [storedWeekVersion(stored), storedWeekVersion(normalizeParsedWorkouts({ workouts: workoutsOf(stored) }))].map(withoutMarks);

/**
 * Which of these rows (with their `parsed_workouts`) are weeks a coach took back: their workouts are still stored and are
 * nobody's plan. A draft never sent is not one, and neither is a row that holds other workouts by now: the web planner saves
 * a coach's new days there as a draft, with no version. What was taken back is in the mark `unpublish` left
 * (`takenBackWeek`), or, before there was one, in the version's body. A doubt is "not taken back": an old day that stays
 * is better than a coach's new one that is lost. Throws PlanNotRead when the versions could not be read.
 */
export async function takenBackIds(db: Db, rows: GivenPlanRow[]): Promise<Set<string>> {
  const drafts = rows.filter((r) => !givenByRow(r));
  if (!drafts.length) return new Set();
  const failed = (e: unknown) => { console.error('[given-plan] versions not read:', (e as { message?: string } | null)?.message); throw new PlanNotRead(); };
  const known = await withWeekAndReader(db, drafts);
  if (known.failed) throw new PlanNotRead();
  const versions = await readVersions(db, known.rows).catch(failed);
  const back = known.rows.filter((r) => versionsSay(r, versions) === 'taken back').map((row) => ({ row, last: lastTakenBack(ofRow(row, versions)) }));
  const unmarked = [...new Set(back.flatMap(({ last }) => last.filter((v) => v.source?.takenBackWeek === undefined).map((v) => v.id as string)))];
  const bodies = new Map<string, unknown>();
  if (unmarked.length) {
    const { data, error } = await db.from('weekly_plan_versions').select('id, body').in('id', unmarked);
    if (error) failed(error);
    for (const v of (data || []) as Array<{ id: string; body: unknown }>) bodies.set(v.id, v.body);
  }
  return new Set(back.filter(({ row, last }) => {
    const now = weekForms(row.parsed_workouts);
    return last.some((v) => (v.source?.takenBackWeek !== undefined ? [withoutMarks(v.source.takenBackWeek)] : bodies.has(v.id as string) ? weekForms(bodies.get(v.id as string)) : []).some((w) => now.includes(w)));
  }).map(({ row }) => row.id));
}

/** Whether a week was given to the runner could not be read. A screen answers "could not be loaded", not "no plan". */
export class PlanNotRead extends Error {
  constructor() { super('the plan could not be read'); this.name = 'PlanNotRead'; }
}

const weekOf = (r: GivenPlanRow) => day(r.week_start_date);

/** `givenPlansOfMany`'s name for one reader's week. */
export const readerWeek = (athleteId: string | null | undefined, week: unknown) => `${athleteId ?? ''}|${day(week)}`;

/**
 * The rows given to their readers, for a list of many people. `notRead` (`readerWeek`): a week whose only answer is an
 * unread row (`unclear`: of those, a week by hand that no later read will tell). That person is "not known" in the list, never "no plan", and the others stay. Throws PlanNotRead when no
 * draft at all could be read.
 */
export async function givenPlansOfMany<T extends GivenPlanRow>(db: Db, rows: T[]): Promise<{ given: T[]; notRead: Set<string>; unclear: Set<string> }> {
  const { given, unread, unclear, allFailed } = await splitGivenPlans(db, rows);
  const key = (r: T) => readerWeek(r.athlete_id, r.week_start_date);
  const have = new Set(given.map(key));
  const notRead = new Set(unread.map(key).filter((k) => !have.has(k)));
  if (notRead.size && allFailed) throw new PlanNotRead();
  const other = new Set(unread.filter((r) => !unclear?.includes(r)).map(key)); // the same week, and a later read can tell
  return { given, notRead, unclear: new Set((unclear ?? []).map(key).filter((k) => !other.has(k))) };
}

/**
 * The rows given to their readers, for a reader of one stream (the club's weeks). Throws PlanNotRead for a week whose only answer is an unread row,
 * but not for an unclear week by hand: that one is left out, or it would take a list of everybody down until the club's week is published.
 */
export async function givenPlans<T extends GivenPlanRow>(db: Db, rows: T[]): Promise<T[]> {
  const { given, notRead, unclear } = await givenPlansOfMany(db, rows);
  if ([...notRead].some((k) => !unclear.has(k))) throw new PlanNotRead();
  return given;
}

/**
 * The weeks this runner has no answer for: their own row is unread, or it would be the club's
 * week (`club(week)`) and that is the unread one.
 */
export function weeksNotRead<T extends GivenPlanRow>(
  split: { given: T[]; unread: T[] }, athleteId: string | null | undefined, club: (week: string) => boolean = () => true,
): Set<string> {
  const own = (r: T) => !!r.athlete_id && r.athlete_id === athleteId;
  const ownWeeks = new Set(split.given.filter(own).map(weekOf));
  const clubWeeks = new Set(split.given.filter((r) => !r.athlete_id).map(weekOf));
  return new Set(split.unread
    .filter((r) => !ownWeeks.has(weekOf(r)) && (own(r) || (!r.athlete_id && club(weekOf(r)) && !clubWeeks.has(weekOf(r)))))
    .map(weekOf));
}

/** `weekly_plans` row as a runner's reader asks it: whose, which week, and what the rule needs. */
export type RunnerPlanRow = GivenPlanRow;

/**
 * The rows ONE RUNNER may see on their own screens (S31): a plan nobody was given is not there. When
 * the runner's own draft is dropped, the club's week of the same week takes its place, but not for a
 * runner with no club group: the club week is never theirs, so that week is "no plan yet".
 *
 * A week that could not be read (`weeksNotRead`) throws PlanNotRead; with `unread: 'omit'`, for a
 * chart of many weeks, that week alone is left out. The club's week never stands in for it.
 *
 * `groupId`: the runner's club group, null for none; leave it out and it is read when needed (a
 * failed read counts as none). Rows keep their order. Staff readers of many people use `givenPlans`.
 */
export async function plansForRunner<T extends RunnerPlanRow>(
  db: Db,
  rows: T[],
  athleteId: string | null | undefined,
  groupId?: string | null,
  opts: { unread?: 'throw' | 'omit' } = {},
): Promise<T[]> {
  const split = await splitGivenPlans(db, rows);
  const { given, dropped, unread } = split;
  let hidden = new Set(dropped.filter((r) => !!r.athlete_id && r.athlete_id === athleteId).map(weekOf));
  if (!hidden.size && !unread.length) return given;
  if (hidden.size && groupId === undefined) {
    const { data } = await db.from('athletes').select('group_id').eq('id', athleteId as string).maybeSingle();
    groupId = (data as { group_id?: string | null } | null)?.group_id ?? null;
  }
  if (groupId) hidden = new Set();
  const lost = weeksNotRead(split, athleteId, (w) => !hidden.has(w));
  if (lost.size && opts.unread !== 'omit') throw new PlanNotRead();
  return given.filter((r) => !!r.athlete_id || (!hidden.has(weekOf(r)) && !lost.has(weekOf(r))));
}
