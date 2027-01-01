/**
 * Item 144: the club shelf of the one workout book with its history. GET /api/workouts/library?history=1, switch `workout_book_history`.
 *
 * The workouts of the club weeks that were published in the last year are READ beside the library, on request, and joined with it into
 * one list without repeats. Nothing is written: no row is copied, moved or marked, and with the switch off nothing is left behind.
 *
 * ── What gets in ──
 * `weekly_plans` rows of the club (`athlete_id` null) that were published (PLAN_STATUSES). Never a trainee's own week, not even its
 * structure, and never a row whose owner was not read: a failed read is no history, not an unfiltered one. Whoever reads this already reads
 * the same weeks in GET /api/plans (staff).
 *
 * ── The same workout ──
 * One name, one type, one structure and one pack. A changed pace is not another workout: the newest one stays. A workout that somebody
 * saved by hand is always its own row, or a copy with one changed pace would vanish behind the week it was copied from.
 *
 * ── A new version of a week's workout ──
 * A week's workout is never written over. The new version is one more row, saved by hand, that says whose place it takes
 * (`replaces`), and the old one is left out of the list. When a later week has the old one again, it is back.
 */
import { createHash } from 'node:crypto';
import type { WorkoutStep } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import {
  LIBRARY_SELECT, WORKOUT_LIBRARY_TABLE, libraryItem, libraryRowsFromPlan, planWorkouts, withoutTwins,
  type LibraryItem, type LibraryType,
} from './library';
import { israelToday } from '@/lib/utils';
import { replacedBy, savedBy, type Replaced } from './library-save';
import { tidyBook } from './book-tidy';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

export const HISTORY_MONTHS = 12;
/** The rows one answer may hold. Whole workouts only: a workout's packs are never cut apart. */
export const MOST_BOOK_ROWS = 1000;
const LIBRARY_PAGE = 1000;
const LIBRARY_PAGES = 3;
/** A year of club weeks is about 52 rows. */
const MOST_WEEKS = 200;

export interface BookFilters {
  type?: LibraryType | null;
  minKm?: number | null;
  maxKm?: number | null;
  group?: number | null;
  /** Words, all of them somewhere in the workout. */
  text?: string | null;
  /** Seconds per km, both ends included. */
  minPace?: number | null;
  maxPace?: number | null;
  limit?: number;
}

export interface BookItem extends LibraryItem {
  /** The newest day it stood in a published week of the last year, YYYY-MM-DD. Null = it did not. */
  plannedOn: string | null;
  /** Every such day, the newest first, at most ten: of a workout with this name and structure, in any pack. */
  usedOn: string[];
  /** Somebody saved it by hand: it is its own workout, also beside one that differs only in a pace. */
  byHand?: true;
  /** Only on a workout that this person may write over: what PATCH asks for. */
  version?: string;
  /** Only from the shelf in order (book-tidy.ts): the same key as an academy entry's `tidy.key` is the same workout. */
  mainKey?: string;
}

export interface BookRead {
  available: true;
  items: BookItem[];
  more: boolean;
  book: { history: 'ready' | 'failed' };
}

/** A name as two people would call it the same: case, spaces, and × typed as x or *. */
export function foldBook(s: string): string {
  return s.normalize('NFKC').toLowerCase()
    .replace(/[\u0591-\u05C7\u200e\u200f\u2066-\u2069]/g, '')
    .replace(/["'׳״”“’]/g, '')
    .replace(/(\d)\s*[x×✕*]\s*(?=[\d(])/g, '$1×')
    .replace(/\s+/g, ' ').trim();
}

/** The steps without paces and words. */
function shape(steps: unknown): unknown[] {
  return (Array.isArray(steps) ? steps as WorkoutStep[] : []).map((s) => [
    s?.type, s?.durationType, s?.durationValue ?? null, s?.durationMaxValue ?? null, s?.repeatCount ?? 1, shape(s?.repeatSteps),
  ]);
}

const stepsOf = (i: LibraryItem): WorkoutStep[] => (Array.isArray(i.workout.steps) ? i.workout.steps as WorkoutStep[] : []);

/** One workout over all its packs. */
export const workoutKey = (i: LibraryItem): string =>
  JSON.stringify([i.group == null ? 'club' : 'pack', i.type, foldBook(i.name), shape(stepsOf(i))]);

const later = (a: string | null, b: string | null): string | null => ((a ?? '') >= (b ?? '') ? a : b);

/** One workout as somebody replaced it: `pack` null = in every pack it has, 1–3 = in that pack alone. */
const replaceKey = (i: LibraryItem, pack: number | null): string =>
  createHash('sha256').update(`${pack ?? 'all'}|${workoutKey(i)}`).digest('hex').slice(0, 32);
/**
 * What a new version of `i` says it replaces: `i` as it stands today, and in the weeks that are out already. `group` is the new version's
 * pack: a version for everybody takes the place of all the packs' rows, and one pack's version leaves the other packs' alone.
 */
export const replacing = (i: BookItem, group: number | null, today: string): Replaced =>
  ({ key: replaceKey(i, group), on: later(i.plannedOn, today) ?? today });
/** Is `i` what `key` replaces? */
export const isReplacedBy = (i: LibraryItem, key: string): boolean =>
  key === replaceKey(i, null) || (i.group != null && key === replaceKey(i, i.group));
/** Every key a new version of this workout may say it replaces, in whichever pack. */
export const keysOfWorkout = (i: LibraryItem): string[] => [null, 1, 2, 3].map((pack) => replaceKey(i, pack));
const isOver = (i: BookItem, gone: ReadonlyMap<string, string>): boolean => {
  const until = [replaceKey(i, null), replaceKey(i, i.group)].map((k) => gone.get(k) ?? '').sort()[1];
  return until !== '' && (i.plannedOn ?? i.lastSeenAt ?? '').slice(0, 10) <= until;
};

/** One name and one structure, for whomever it was written: which days it stood on. */
const keyOfUse = (i: LibraryItem): string => JSON.stringify([foldBook(i.name), shape(stepsOf(i))]);

/** The published club weeks as items, each with the day it stood on. Pure. `athlete_id` has to be there and null. */
export function historyItems(plans: Row[]): BookItem[] {
  const out: BookItem[] = [];
  for (const p of plans) {
    if (p.athlete_id !== null || typeof p.week_start_date !== 'string') continue;
    for (const { group, workout } of planWorkouts(p.parsed_workouts)) {
      const day = Number(workout?.dayOfWeek);
      if (!Number.isInteger(day) || day < 0 || day > 6) continue;
      const one = { workouts: [workout] };
      const on = planDayKey(p.week_start_date.slice(0, 10), day);
      const [row] = libraryRowsFromPlan(group == null ? one : { [`group${group}`]: one }, String(p.id));
      if (!row) continue;
      const item = libraryItem({ ...row, id: `week-${row.fingerprint.slice(0, 32)}`, first_seen_at: on, last_seen_at: on });
      out.push({ ...item, plannedOn: on, usedOn: [] });
    }
  }
  return out;
}

/** One row for one workout of one pack, the newest first. `kept` rows are never joined with another. Pure. */
export function withoutRepeats(items: BookItem[], kept: ReadonlySet<string> = new Set()): BookItem[] {
  const at = (i: BookItem) => (i.plannedOn ?? i.lastSeenAt ?? '').slice(0, 10);
  const newest = [...items].sort((a, b) => at(b).localeCompare(at(a)));
  const out = new Map<string, BookItem>();
  for (const i of newest) {
    const key = kept.has(i.id) ? i.id : `${i.group ?? 0}|${workoutKey(i)}`;
    const there = out.get(key);
    if (!there) { out.set(key, i); continue; }
    const first = [there.firstSeenAt, i.firstSeenAt].filter((x): x is string => !!x).sort()[0] ?? null;
    out.set(key, { ...there, plannedOn: later(there.plannedOn, i.plannedOn), firstSeenAt: first });
  }
  return [...out.values()].map((i) => ({ ...i, lastSeenAt: i.plannedOn ?? i.lastSeenAt }))
    .sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
}

// ── search ──

const TYPE_WORDS: Record<LibraryType, string> = {
  long_run: 'ארוכה long run', intervals: 'אינטרוולים מהיר intervals', tempo: 'טמפו tempo', fartlek: 'פארטלק fartlek',
  progressive: 'מתגברת progressive', easy: 'קל קלה easy',
};
const clock = (sec: number): string => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

function amountWords(s: WorkoutStep): string {
  const v = num(s.durationValue);
  if (!v || s.durationType === 'open') return '';
  if (s.durationType === 'time') return `${clock(v)} ${Math.round(v / 6) / 10} דק`;
  return v >= 1000 ? `${v} מ ${Math.round(v / 10) / 100} קמ` : `${v} מ`;
}
function stepWords(steps: WorkoutStep[], times = 1): string {
  return steps.map((s) => {
    const n = num(s.repeatCount) ?? 1;
    if (s.repeatSteps?.length) return `${n}× ${stepWords(s.repeatSteps, n)}`;
    const reps = Math.max(n, times);
    const v = num(s.durationValue);
    const paces = [s.targetPaceMinPerKm, s.targetPaceMaxPerKm, s.group2Pace?.min, s.group2Pace?.max, s.group3Pace?.min, s.group3Pace?.max];
    return [reps > 1 && v ? `${reps}×${v}` : '', amountWords(s), s.notes ?? '', ...paces.map((p) => (num(p) ? clock(p as number) : ''))].join(' ');
  }).join(' ');
}
/** Every typed word is somewhere in the workout: its name, type, kilometres, description, amounts, paces or notes. */
export function hasWords(i: LibraryItem, text: string): boolean {
  const words = foldBook(text).split(' ').filter(Boolean);
  if (!words.length) return true;
  const km = i.distanceKm == null ? '' : `${i.distanceKm} ${Math.round(i.distanceKm * 10) / 10} קמ`;
  const hay = foldBook([i.name, TYPE_WORDS[i.type], km, String(i.workout.description ?? ''), stepWords(stepsOf(i))].join(' '));
  return words.every((w) => hay.includes(w));
}

const REST = new Set(['rest', 'recovery', 'warmup', 'cooldown']);
const flat = (steps: WorkoutStep[]): WorkoutStep[] => steps.flatMap((s) => (s.repeatSteps?.length ? flat(s.repeatSteps) : [s]));
/** The paces of the work, for one pack or for all. A row of one pack has its pace in the main fields. */
function paces(i: LibraryItem, group: number | null): Array<[number, number]> {
  const all = flat(stepsOf(i));
  const work = all.filter((s) => !REST.has(s.type));
  const packs = i.group == null ? (group ? [group] : [1, 2, 3]) : [1];
  return (work.length ? work : all).flatMap((s) => packs.flatMap((n): Array<[number, number]> => {
    const own = n === 2 ? s.group2Pace : n === 3 ? s.group3Pace : null;
    const a = num(own?.min) ?? num(s.targetPaceMinPerKm) ?? num(s.targetPaceMaxPerKm);
    const b = num(own?.max) ?? num(s.targetPaceMaxPerKm) ?? a;
    return a && b && s.targetType !== 'heart_rate' ? [[Math.min(a, b), Math.max(a, b)]] : [];
  }));
}

export function fits(i: LibraryItem, f: BookFilters): boolean {
  if (f.type && i.type !== f.type) return false;
  if (f.minKm != null && (i.distanceKm ?? -1) < f.minKm) return false;
  if (f.maxKm != null && (i.distanceKm ?? Infinity) > f.maxKm) return false;
  if (f.group != null && i.group != null && i.group !== f.group) return false;
  if (f.minPace != null || f.maxPace != null) {
    const lo = f.minPace ?? 0, hi = f.maxPace ?? Infinity;
    if (!paces(i, f.group ?? null).some(([a, b]) => a <= hi && b >= lo)) return false;
  }
  return f.text ? hasWords(i, f.text) : true;
}

/** The first `limit` rows, with every pack of the last workout that is in. */
export function wholeWorkouts(items: BookItem[], limit: number): { items: BookItem[]; more: boolean } {
  if (items.length <= limit) return { items, more: false };
  const sizes = new Map<string, number>();
  for (const i of items) sizes.set(workoutKey(i), (sizes.get(workoutKey(i)) ?? 0) + 1);
  const taken = new Set<string>();
  let n = 0;
  for (const i of items) {
    const key = workoutKey(i);
    if (taken.has(key)) continue;
    if (n + (sizes.get(key) ?? 1) > limit && taken.size > 0) break;
    n += sizes.get(key) ?? 1;
    taken.add(key);
  }
  return { items: items.filter((i) => taken.has(workoutKey(i))), more: true };
}

// ── reading ──

/** The library's rows, newest first; null = the table is missing. */
export async function libraryRows(db: Db): Promise<{ rows: Row[]; more: boolean } | null> {
  const rows: Row[] = [];
  for (let page = 0; page < LIBRARY_PAGES; page++) {
    const from = page * LIBRARY_PAGE;
    const { data, error } = await db.from(WORKOUT_LIBRARY_TABLE).select(LIBRARY_SELECT)
      .order('last_seen_at', { ascending: false }).order('id').range(from, from + LIBRARY_PAGE - 1);
    if (error) {
      if (isMissingTable(error)) return null;
      throw error;
    }
    rows.push(...((data ?? []) as unknown as Row[]));
    if ((data ?? []).length < LIBRARY_PAGE) return { rows, more: false };
  }
  return { rows, more: true };
}

/** The first day of the history, YYYY-MM-DD. */
export function historyFrom(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - HISTORY_MONTHS);
  return d.toISOString().slice(0, 10);
}

/** null = not read. */
async function clubWeeks(db: Db, today: string): Promise<Row[] | null> {
  try {
    const { data, error } = await db.from('weekly_plans')
      .select('id, athlete_id, week_start_date, parsed_workouts')
      .eq('coach_id', COACH_ID).is('athlete_id', null).in('status', [...PLAN_STATUSES])
      .gte('week_start_date', historyFrom(today))
      .order('week_start_date', { ascending: false }).limit(MOST_WEEKS);
    if (error) throw error;
    return (data ?? []) as unknown as Row[];
  } catch (err) {
    console.error('[workouts/library] the history was not read:', errorCode(err));
    return null;
  }
}

/**
 * The library and the published weeks as one list. The weeks failing leaves the library, and says so; the library failing throws.
 * `mayUpdate`: may this person write over the workout that `savedBy` saved?
 * `tidy`: in order, for showing alone (./book-tidy). Whoever looks a row up to write beside it reads the book as it is.
 */
export async function readBook(
  db: Db, f: BookFilters, mayUpdate: (by: string) => boolean, today = israelToday(), { tidy = false }: { tidy?: boolean } = {},
): Promise<BookRead> {
  const { items, over, more, history } = await wholeBook(db, mayUpdate, today);
  const all = tidy ? tidyBook(items, over) : items;
  const cut = wholeWorkouts(all.filter((i) => fits(i, f)), Math.min(f.limit ?? MOST_BOOK_ROWS, MOST_BOOK_ROWS));
  return { available: true, items: cut.items, more: cut.more || more, book: { history } };
}

/**
 * Everything `readBook` may show, before the filters and the limit. `more` = the library has rows past the ones that were read.
 * `over`: what was left out because somebody saved a new version of it.
 * `versionOf`: of a row that is a new version of a week's workout, by its id, the key it replaces. It stays on the server.
 */
export async function wholeBook(
  db: Db, mayUpdate: (by: string) => boolean, today = israelToday(),
): Promise<{ items: BookItem[]; more: boolean; history: 'ready' | 'failed'; versionOf: ReadonlyMap<string, string>; over: BookItem[] }> {
  const [library, weeks] = await Promise.all([libraryRows(db), clubWeeks(db, today)]);
  const hand = new Set<string>();
  const gone = new Map<string, string>();
  const uses = new Map<string, Set<string>>();
  const versions = new Map<string, string>();
  const versionOf = new Map<string, string>();
  const history = historyItems(weeks ?? []);
  for (const i of history) uses.set(keyOfUse(i), (uses.get(keyOfUse(i)) ?? new Set<string>()).add(i.plannedOn as string));
  // A trainee's structure stays out when a club workout has it: also one that only the history has.
  const asRows = history.map((i) => ({ id: i.id, workout: i.workout } as Row));
  const rows = withoutTwins([...(library?.rows ?? []), ...asRows]).filter((r) => r.fingerprint !== undefined);
  const saved = rows.map((r): BookItem => {
    const by = savedBy(r.workout);
    if (by) {
      hand.add(String(r.id));
      const old = replacedBy(r.workout);
      if (old) versionOf.set(String(r.id), old.key);
      if (old && old.on > (gone.get(old.key) ?? '')) gone.set(old.key, old.on);
      if (mayUpdate(by)) versions.set(String(r.id), String(r.fingerprint));
    }
    return { ...libraryItem(r), plannedOn: null, usedOn: [] };
  });
  const joined = withoutRepeats([...saved, ...history], hand);
  const isOut = (i: BookItem) => !hand.has(i.id) && isOver(i, gone);
  const all = joined.filter((i) => !isOut(i))
    .map((i): BookItem => {
      const usedOn = [...(uses.get(keyOfUse(i)) ?? [])].sort().reverse().slice(0, 10);
      const version = versions.get(i.id);
      return { ...i, usedOn, plannedOn: i.plannedOn ?? usedOn[0] ?? null, ...(hand.has(i.id) ? { byHand: true as const } : {}), ...(version ? { version } : {}) };
    });
  return { items: all, more: library?.more ?? false, history: weeks ? 'ready' : 'failed', versionOf, over: joined.filter(isOut) };
}

