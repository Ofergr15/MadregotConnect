import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { areTwins, TWIN_START_MS, type TwinCandidate } from '@/lib/academy/twins';
import { FEATURES, resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';

/**
 * `only_me_everywhere` (whole club, off): a run its runner marked "רק אני" (`feed_items.visibility = 'private'`) also stays out of
 * the club's record boards (lib/prs/only-me-board), the race results and the record cards in the feed. A second copy of it stays
 * out of every place the run itself does (onlyMeHidden: the feed, the run page, the profile, search, the club's today). The runner and staff get
 * everything. The marks are read with every answer and nothing is written, so marking a run and opening it again both show at once.
 *
 * A second copy of the run (Garmin and Strava) counts as marked too. Marks that could not be read: other members' runs are left out,
 * and the answer says so (the boards answer 503, the rest carry `missing: ['marks']`).
 * Km totals are not touched.
 */
type Db = Pick<SupabaseClient, 'from'>;
export interface OnlyMeViewer { athleteId?: string | null; isStaff?: boolean; isSuperUser?: boolean }

/** null = this server has not read the switch yet. */
let lastKnown: boolean | null = null;

/**
 * The switch. Not read = what it was the last time this server read it. A server that never read it asks twice, and then goes by
 * this deploy's default (flags.ts): while that is off, a switch nobody could read must not take the boards down for everybody.
 */
export async function onlyMeOn(db: Db): Promise<boolean> {
  for (let left = lastKnown === null ? 2 : 1; left > 0; left--) {
    try {
      const { rows, failed } = await readClubEnablementRows(['only_me_everywhere'], db as SupabaseClient);
      if (!failed) return (lastKnown = resolveClubScope('only_me_everywhere', rows ?? []));
    } catch { /* not read */ }
  }
  return lastKnown ?? FEATURES.only_me_everywhere.defaultEnabled;
}

const seesAll = (v: OnlyMeViewer) => !!v.isStaff || !!v.isSuperUser;

/** One marked run. `start` null: its row is gone. */
export interface OnlyMeRun { id: string; start: string | null; distance?: number | null; duration?: number | null }
/** runner id → their marked runs. */
export type OnlyMeRuns = Map<string, OnlyMeRun[]>;

/** Ids ride in the address of the read, so a long list goes in parts. */
const IDS_PER_READ = 100;
const inParts = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / IDS_PER_READ) }, (_, i) => ids.slice(i * IDS_PER_READ, (i + 1) * IDS_PER_READ));

interface MarkRow {
  activity_id: string; author_athlete_id: string | null;
  athlete_activities?: { athlete_id?: string | null; start_time?: string | null; distance?: number | null; duration?: number | null } | null;
}

/** Everybody's marked runs, or those of `athleteIds`. null = not read. A deleted card keeps its mark. */
export async function readOnlyMeRuns(db: Db, athleteIds?: string[]): Promise<OnlyMeRuns | null> {
  if (athleteIds && !athleteIds.length) return new Map();
  try {
    const read = (ids?: string[]) => fetchAllRows<MarkRow>((from, to) => {
      const q = db.from('feed_items').select('activity_id, author_athlete_id, athlete_activities!activity_id(athlete_id, start_time, distance, duration)')
        .eq('visibility', 'private').not('activity_id', 'is', null);
      return (ids ? q.in('author_athlete_id', ids) : q).order('id').range(from, to) as unknown as PromiseLike<{ data: MarkRow[] | null; error: unknown }>;
    });
    const rows = athleteIds ? (await Promise.all(inParts(athleteIds).map(read))).flat() : await read();
    const out: OnlyMeRuns = new Map();
    for (const r of rows) {
      const owner = r.athlete_activities?.athlete_id ?? r.author_athlete_id;
      if (!owner) continue;
      const a = r.athlete_activities;
      const run = { id: String(r.activity_id), start: a?.start_time ?? null, distance: a?.distance, duration: a?.duration };
      const list = out.get(String(owner));
      if (list) list.push(run); else out.set(String(owner), [run]);
    }
    return out;
  } catch (err) {
    console.error('only-me marks not read:', errorCode(err));
    return null;
  }
}

const ms = (iso: string) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);

/** Is this run (or a copy of it that began at about the same time) one of the runner's marked runs? */
export function isMarked(marks: OnlyMeRun[] | undefined, activityId: string | null | undefined, start: string | null | undefined): boolean {
  if (!marks) return false;
  const at = start && start.length > 10 ? ms(start) : NaN;
  return marks.some((m) => m.id === activityId || (!!m.start && Math.abs(ms(m.start) - at) <= TWIN_START_MS));
}

/** One runner's runs without the marked ones and their copies. */
export function withoutMarked<T extends { id?: string; start_time: string; distance?: number | null; duration?: number | null }>(runs: T[], marks: OnlyMeRun[] | undefined): T[] {
  if (!marks?.length) return runs;
  const ids = new Set(marks.map((m) => m.id));
  const as = (r: T): TwinCandidate => ({ id: r.id ?? '', start_time: r.start_time, distance: r.distance, duration: r.duration });
  const marked = runs.filter((r) => !!r.id && ids.has(r.id)).map(as);
  return runs.filter((r) => !(r.id && ids.has(r.id)) && !marked.some((m) => areTwins(m, as(r))));
}

/** A run as far as the caller has it. What tells two copies apart (start, distance, duration) is read here when it is not given. */
export interface OnlyMeCandidate { id: string; athlete_id?: string | null; start_time?: string | null; distance?: number | null; duration?: number | null }
/** `unread`: the marks could not be read, and then `ids` is every run of another member. */
export interface OnlyMeHidden { ids: Set<string>; unread: boolean }

/** Of these runs, those this viewer does not get: a marked run, or a second copy of one. Nothing is read for the runner or staff. Never throws. */
export async function onlyMeHidden(db: Db, viewer: OnlyMeViewer, runs: OnlyMeCandidate[]): Promise<OnlyMeHidden> {
  if (seesAll(viewer) || !othersOf(viewer, runs).length || !(await onlyMeOn(db))) return { ids: new Set(), unread: false };
  return hiddenOf(db, viewer, runs);
}

const othersOf = (viewer: OnlyMeViewer, runs: OnlyMeCandidate[]) => runs.filter((r) => !viewer.athleteId || String(r.athlete_id) !== viewer.athleteId);

/** onlyMeHidden for a caller that knows the switch is on. */
async function hiddenOf(db: Db, viewer: OnlyMeViewer, runs: OnlyMeCandidate[]): Promise<OnlyMeHidden> {
  const others = othersOf(viewer, runs);
  const all = (): OnlyMeHidden => ({ ids: new Set(others.map((r) => r.id)), unread: true });
  const marks = await readOnlyMeRuns(db, [...new Set(others.flatMap((r) => (r.athlete_id ? [String(r.athlete_id)] : [])))]);
  if (!marks) return all();
  const ids = new Set<string>();
  const asked = others.filter((r) => {
    const mine = marks.get(String(r.athlete_id));
    if (mine?.some((m) => m.id === r.id)) ids.add(r.id);
    return !!mine && !ids.has(r.id);
  });
  try {
    const bare = asked.filter((r) => !r.start_time || r.distance === undefined || r.duration === undefined).map((r) => r.id);
    const read = new Map((await Promise.all(inParts([...new Set(bare)]).map(async (part) => {
      const { data, error } = await db.from('athlete_activities').select('id, start_time, distance, duration').in('id', part);
      if (error) throw error;
      return (data ?? []) as TwinCandidate[];
    }))).flat().map((r) => [String(r.id), r]));
    for (const r of asked) {
      const run = read.get(r.id) ?? r;
      if (!run.start_time) continue; // its row is gone
      const as = { id: r.id, start_time: run.start_time, distance: run.distance, duration: run.duration };
      if (marks.get(String(r.athlete_id))!.some((m) => m.start && areTwins({ id: m.id, start_time: m.start, distance: m.distance, duration: m.duration }, as))) ids.add(r.id);
    }
    return { ids, unread: false };
  } catch (err) {
    console.error('only-me copies not read:', errorCode(err));
    return all();
  }
}

/**
 * The runs this viewer may get, with every copy of a marked one left out. `shape`: what tells two copies of one run.
 * `unread` is called when the marks could not be read, and then only the viewer's own runs come back.
 */
export async function withoutOnlyMeRuns<T>(db: Db, viewer: OnlyMeViewer, runs: T[], shape: (run: T) => TwinCandidate, unread?: () => void): Promise<T[]> {
  const hidden = await onlyMeHidden(db, viewer, runs.map(shape));
  if (hidden.unread) unread?.();
  return hidden.ids.size ? runs.filter((r) => !hidden.ids.has(shape(r).id)) : runs;
}

// ── record cards ────────────────────────────────────────────────────────────

/** `payload.kind` of the two cards about a record (lib/prs/new-record-alert, lib/records/club-record-card). */
const CARD_KINDS = ['personal_record', 'club_record'];
interface RecordCard {
  kind: string; athleteId?: string | null; activityId?: string | null; date?: string | null;
  previous?: { athleteId?: string; date?: string | null } | null;
}
export interface CardRow { payload?: unknown; author_athlete_id?: string | null; activity_id?: string | null; athlete_activities?: unknown }

/** The run a feed row is about, by its embed or its column. */
function runOfCard(r: CardRow): OnlyMeCandidate | null {
  const a = r.athlete_activities as OnlyMeCandidate | null | undefined;
  const id = a?.id ?? r.activity_id;
  return id ? { ...a, id: String(id), athlete_id: a?.athlete_id ?? r.author_athlete_id } : null;
}

export function recordCardOf(payload: unknown): RecordCard | null {
  const p = payload as RecordCard | null | undefined;
  return p && typeof p === 'object' && CARD_KINDS.includes(p.kind) ? p : null;
}

/** A stated record has a day and no hour; a run has both. */
const isRunTime = (date: string | null | undefined): date is string => !!date && date.length > 10;

/**
 * The rows with the record cards of marked runs left out, and the earlier record on a club card taken off when it is a marked run
 * of somebody else. The card of a second copy of a marked run is left out too; it throws when the marks of the runs on the page
 * were not read, so a page is not answered without most of its runs. No read at all when there is no such card among them.
 */
export async function withoutOnlyMeCards<T extends CardRow>(db: Db, viewer: OnlyMeViewer, rows: T[]): Promise<T[]> {
  if (seesAll(viewer) || !rows.some((r) => recordCardOf(r.payload) || othersOf(viewer, [runOfCard(r)].filter((x) => x !== null)).length) || !(await onlyMeOn(db))) return rows;
  const copies = await hiddenOf(db, viewer, rows.flatMap((r) => runOfCard(r) ?? []));
  if (copies.unread) throw new Error('only-me marks not read');
  const mine = (id: string | null | undefined) => !!id && id === viewer.athleteId;
  const holder = (r: CardRow, card: RecordCard) => r.author_athlete_id ?? card.athleteId ?? null;
  const cards = rows.flatMap((r) => { const card = recordCardOf(r.payload); return card ? [{ r, card }] : []; });
  const people = cards.flatMap(({ r, card }) => [holder(r, card), card.previous?.athleteId]).filter((id): id is string => !!id && !mine(id));
  // A personal card does not say when the run was.
  const undated = cards.filter(({ r, card }) => card.activityId && !isRunTime(card.date) && !mine(holder(r, card))).map((c) => c.card.activityId as string);
  const [marks, starts] = await Promise.all([readOnlyMeRuns(db, [...new Set(people)]), runStarts(db, [...new Set(undated)])]);

  const hidden = (who: string | null, id: string | null | undefined, start: string | null | undefined) =>
    !marks || !who || !start || isMarked(marks.get(who), id, start);
  return rows.flatMap((r) => {
    const run = runOfCard(r);
    if (run && copies.ids.has(run.id)) return [];
    const card = recordCardOf(r.payload);
    if (!card) return [r];
    const who = holder(r, card);
    const start = isRunTime(card.date) ? card.date : starts.get(card.activityId ?? '');
    if (card.activityId && !mine(who) && hidden(who, card.activityId, start)) return [];
    const was = card.previous;
    if (!was || !isRunTime(was.date) || mine(was.athleteId) || !hidden(was.athleteId ?? null, null, was.date)) return [r];
    return [{ ...r, payload: { ...card, previous: null } }];
  });
}

/** For a route that holds one item: is it a record card, or the card of a copy, that this viewer does not get? Throws as above. */
export async function onlyMeCardHidden(db: Db, viewer: OnlyMeViewer, row: CardRow): Promise<boolean> {
  return (await withoutOnlyMeCards(db, viewer, [row])).length === 0;
}

/** activity id → its start. One that is missing here was not read, or is gone. */
async function runStarts(db: Db, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  try {
    const parts = await Promise.all(inParts(ids).map(async (part) => (await db.from('athlete_activities').select('id, start_time').in('id', part)).data ?? []));
    return new Map((parts.flat() as Array<{ id: string; start_time: string }>).map((a) => [String(a.id), a.start_time]));
  } catch {
    return new Map();
  }
}
