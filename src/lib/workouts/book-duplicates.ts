/**
 * Item 159: the book does not get the same workout twice under two names. Switch `workout_book_no_duplicates`, asked for whoever saves.
 *
 * What a person saves is compared, and only with what that person may see in the book: a new workout (`saveGuarded`), an edit or a rename
 * (`changeGuarded`), and the academy's import (`saveManyGuarded`). The workouts of a published week are not asked here.
 *
 * ── The same workout ──
 * The same steps in the same order, once the repeats are written out: how long each one is, what kind it is, and how fast.
 * "4 × (1000, 90 s)" and the same eight steps one by one are one workout. A name, words in a note and a date say nothing here, but a pace
 * that is only in a note is a pace ("3:30 (3:40) ((3:50))"). A work step with no length is told by its note: nothing else says what it is.
 *
 * ── Paces ──
 * A pace is compared pack by pack. A workout for everybody is in the book when all three packs have it there with their own pace; one
 * pack's workout is, when that pack has it. A relative pace (the academy's book) is compared as it is written.
 */
import { createHash, randomUUID } from 'node:crypto';
import { foldBook } from './library-history';
import { pacesOf } from './library-save';

type Json = Record<string, unknown>;
type Pack = 1 | 2 | 3;
type Band = [number, number];

/** A workout with more steps than this once its repeats are written out is compared with the repeats as they are. */
const MOST_WRITTEN_OUT = 1000;

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const stepsIn = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
const tenth = (v: number): number => Math.round(v * 10) / 10;

/** One end missing = both ends are the one that is there; the order they are written in does not matter. */
function band(a: unknown, b: unknown, round: (v: number) => number = Math.round): Band | null {
  const x = num(a) ?? num(b);
  const y = num(b) ?? x;
  return x === null || y === null ? null : [round(Math.min(x, y)), round(Math.max(x, y))];
}

const seconds = (clock: string): number => Number(clock.split(':')[0]) * 60 + Number(clock.split(':')[1]);
const bandIn = (text: string | undefined): Band | null => {
  const found = text?.match(/\d{1,2}:\d{2}/g);
  return found ? band(seconds(found[0]), seconds(found[1] ?? found[0])) : null;
};
/** The paces a note says, by pack: "3:30 (3:40) ((3:50))". */
function bandsInNote(step: Json): Array<Band | null> {
  const text = typeof step.notes === 'string' ? pacesOf(step.notes, step) : '';
  const [, one, two, three] = /^([^(]*)(?:\(([^()]*)\))?\s*(?:\(\(([^()]*)\)\))?/.exec(text) ?? [];
  return [bandIn(one), bandIn(two), bandIn(three)];
}

/** What a step asks of `pack`. `own` = the workout is that pack's alone, so its pace is in the main fields. */
function effort(s: Json, pack: Pack, own: boolean): unknown {
  const main = pack === 1 || own;
  const other = (k: string): Band | null => {
    const v = main ? null : s[`group${pack}${k}`];
    return isObject(v) ? band(v.min, v.max) : null;
  };
  const heart = other('HeartRate') ?? band(s.targetHrMinPct, s.targetHrMaxPct);
  if (s.targetType === 'heart_rate' && heart) return ['heart', heart];
  if (isObject(s.intensity)) {
    const relative = band(s.intensity.fastPct, s.intensity.slowPct, tenth);
    if (relative) return ['relative', relative];
  }
  const said = bandsInNote(s);
  const written = band(s.targetPaceMinPerKm, s.targetPaceMaxPerKm);
  const pace = other('Pace') ?? (own ? written ?? said[pack - 1] ?? said[0] : pack === 1 ? written ?? said[0] : said[pack - 1] ?? written ?? said[0]);
  if (pace) return ['pace', pace];
  return isWork(s) && typeof s.targetZone === 'string' && s.targetZone ? ['zone', s.targetZone] : null;
}

const isWork = (s: Json): boolean => s.type === 'interval' || s.type === 'active';

function leaf(s: Json, target: (s: Json) => unknown): unknown {
  const value = s.durationType === 'open' ? null : num(s.durationValue);
  const most = s.durationType === 'time' ? num(s.durationMaxValue) : null;
  const length = value === null ? ['open'] : [s.durationType, Math.round(value), most && Math.round(most) > Math.round(value) ? Math.round(most) : 0];
  const words = value === null && isWork(s) && typeof s.notes === 'string' ? foldBook(s.notes) : '';
  // "interval" and "active" are two words for the work; a rest and a recovery run are not the same thing.
  return [isWork(s) ? 'work' : s.type, length, target(s), words];
}

const timesOf = (s: Json): number => Math.max(1, Math.round(num(s.repeatCount) ?? 1));
const writtenOut = (steps: Json[]): number => steps.reduce((n, s) => {
  const inner = stepsIn(s.repeatSteps);
  return n + timesOf(s) * (inner.length ? writtenOut(inner) : 1);
}, 0);

function sequence(steps: Json[], target: (s: Json) => unknown): unknown[] {
  const whole = writtenOut(steps) <= MOST_WRITTEN_OUT;
  const walk = (list: Json[]): unknown[] => list.flatMap((s) => {
    const inner = stepsIn(s.repeatSteps);
    const once = inner.length ? walk(inner) : [leaf(s, target)];
    const times = timesOf(s);
    if (times === 1) return once;
    return whole ? Array.from({ length: times }, () => once).flat() : [['times', times, once]];
  });
  return walk(steps);
}

/** What the workout is for one pack. */
const forPack = (steps: Json[], pack: Pack, own: boolean): string => JSON.stringify(sequence(steps, (s) => effort(s, pack, own)));
/** The same without how fast: a pack's version of a workout has the other packs' steps. */
const withoutPace = (steps: Json[]): string => JSON.stringify(sequence(steps, () => null));

/** A workout in the book, or on its way there. `group` null = for everybody. */
export interface BookEntry {
  id: string; name: string; group: number | null; steps: unknown;
  /** Another pack's row of the very workout that the wanted one is a new version of: its name is not taken. */
  sameWorkout?: boolean;
}
export interface Existing { id: string; name: string }

const packsOf = (group: number | null): Pack[] => (group === null ? [1, 2, 3] : [group as Pack]);

export type Found =
  | { found: 'nothing' }
  | { found: 'same'; existing: Existing; /** Under the very name that is asked for. */ sameName: boolean }
  | { found: 'name'; existing: Existing };

/** Is the workout, or its name, in `book`? The same workout comes before the same name. Pure. */
export function findInBook(wanted: Omit<BookEntry, 'id'>, book: readonly BookEntry[]): Found {
  const steps = stepsIn(wanted.steps);
  const packs = packsOf(wanted.group);
  const keys = packs.map((p) => forPack(steps, p, wanted.group !== null));
  const name = foldBook(wanted.name);

  // The packs' rows of one workout have one name, so which packs have it is counted by name.
  const have = new Map<string, { first: BookEntry; packs: Set<Pack> }>();
  // No steps at all say nothing, so two of those are not one workout.
  for (const e of steps.length ? book : []) {
    const there = stepsIn(e.steps);
    packs.forEach((p, i) => {
      if ((e.group !== null && e.group !== p) || forPack(there, p, e.group !== null) !== keys[i]) return;
      const key = foldBook(e.name);
      const one = have.get(key) ?? { first: e, packs: new Set<Pack>() };
      one.packs.add(p);
      have.set(key, one);
    });
  }
  const whole = [...have].filter(([, v]) => v.packs.size === packs.length);
  const same = whole.find(([n]) => n === name) ?? whole[0];
  if (same) return { found: 'same', existing: { id: same[1].first.id, name: same[1].first.name }, sameName: same[0] === name };

  const shape = withoutPace(steps);
  const taken = book.find((e) => foldBook(e.name) === name && !e.sameWorkout
    // Another pack's version of this very workout: a week has its packs under one name too.
    && !(wanted.group !== null && e.group !== null && e.group !== wanted.group && withoutPace(stepsIn(e.steps)) === shape));
  return taken ? { found: 'name', existing: { id: taken.id, name: taken.name } } : { found: 'nothing' };
}

/** A name with nothing in it that can be read is no name. */
export const hasName = (v: unknown): boolean => typeof v === 'string' && foldBook(v) !== '';

/**
 * The id of the first row with this structure on this `shelf`. Two saves at the same moment ask for the same id, and the table's own key
 * lets one of them in: no lock and no migration.
 */
export function firstId(shelf: string, w: Omit<BookEntry, 'id' | 'name'>): string {
  const keys = packsOf(w.group).map((p) => forPack(stepsIn(w.steps), p, w.group !== null));
  const h = createHash('sha256').update(JSON.stringify(['book-159', shelf, w.group, keys])).digest('hex');
  const variant = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** `complete` false = a part of the book was not read. */
export interface BookSeen { entries: BookEntry[]; complete: boolean }

export type GuardedSave<T> =
  /** `checked` false = the book, or a part of it, was not read: there may be such a workout. */
  | { outcome: 'saved'; row: T; checked: boolean }
  | { outcome: 'already_in_book'; existing: Existing }
  | { outcome: 'name_taken'; existing: Existing }
  /** The table refused the row and the book does not show why. */
  | { outcome: 'conflict' }
  | { outcome: 'error'; error: unknown };

/** Two members, not one with either outcome: TypeScript only leaves out a whole member when `outcome` is asked one by one. */
type Refusal = { outcome: 'already_in_book'; existing: Existing } | { outcome: 'name_taken'; existing: Existing };
interface Look { no: Refusal | null; checked: boolean; /** The same steps are there, under another name. */ twin: boolean }
interface Asked { saveAnyway: boolean; /** Is the name asked for as well? */ name: boolean }

/** What `entries` have to say about `wanted`. Pure. */
function judge(wanted: Omit<BookEntry, 'id'>, entries: readonly BookEntry[], asked: Asked): Omit<Look, 'checked'> {
  const f = findInBook(wanted, entries);
  if (f.found === 'same' && (f.sameName || !asked.saveAnyway)) return { no: { outcome: 'already_in_book', existing: f.existing }, twin: true };
  if (f.found === 'name' && asked.name) return { no: { outcome: 'name_taken', existing: f.existing }, twin: false };
  if (f.found === 'same' && asked.name) {
    // Saved anyway under its own name: that name must be free as well.
    const named = entries.find((e) => foldBook(e.name) === foldBook(wanted.name) && !e.sameWorkout);
    if (named) return { no: { outcome: 'name_taken', existing: { id: named.id, name: named.name } }, twin: true };
  }
  return { no: null, twin: f.found === 'same' };
}

const notRead = (err: unknown) => console.error('[workout-book] the book was not compared:', (err as { code?: string } | null)?.code ?? 'failed');
const isTaken = (error: unknown) => (error as { code?: string } | null)?.code === '23505';

async function compare(wanted: Omit<BookEntry, 'id'>, asked: Asked, read: () => Promise<BookSeen>): Promise<Look> {
  let seen: BookSeen;
  try {
    seen = await read();
  } catch (err) {
    notRead(err);
    return { no: null, checked: false, twin: false };
  }
  const said = judge(wanted, seen.entries, asked);
  return { ...said, checked: said.no !== null || seen.complete };
}

/** Compares, and saves when there is nothing to say. A book that was not read does not stop the save. */
export async function saveGuarded<T>(wanted: Omit<BookEntry, 'id'>, how: {
  shelf: string;
  saveAnyway: boolean;
  /** What this person may see. Throws, or `complete: false`, when it was not all read. */
  read: () => Promise<BookSeen>;
  /** `id` undefined = the table gives one. */
  insert: (id: string | undefined) => Promise<{ data: T | null; error: unknown }>;
}): Promise<GuardedSave<T>> {
  const look = () => compare(wanted, { saveAnyway: how.saveAnyway, name: true }, how.read);

  let seen = await look();
  if (seen.no) return seen.no;
  let done = await how.insert(seen.twin ? undefined : firstId(how.shelf, wanted));
  if (isTaken(done.error)) {
    // Somebody saved it since the book was read, or the row with this id was changed into another workout.
    seen = await look();
    if (seen.no) return seen.no;
    done = await how.insert(undefined);
    if (isTaken(done.error)) return { outcome: 'conflict' };
  }
  return done.error || !done.data ? { outcome: 'error', error: done.error } : { outcome: 'saved', row: done.data, checked: seen.checked };
}

export type GuardedChange<T> =
  /** `row` null = there was no such row to write over. `checked` null = neither the steps nor the name are new, so nothing was compared. */
  | { outcome: 'saved'; row: T | null; checked: boolean | null }
  | Refusal
  | { outcome: 'conflict' }
  | { outcome: 'error'; error: unknown };

/**
 * An edit of the row `held`, which is never compared with itself. Only what the edit changes is asked: new steps, whether that workout is
 * there; a new name, whether it is free. So a workout that already has a twin, or shares its name, can still get its notes corrected.
 */
export async function changeGuarded<T>(held: Omit<BookEntry, 'sameWorkout'>, next: { name: string; steps: unknown }, how: {
  saveAnyway: boolean;
  read: () => Promise<BookSeen>;
  write: () => Promise<{ data: T | null; error: unknown }>;
}): Promise<GuardedChange<T>> {
  const own = held.group !== null;
  const newSteps = packsOf(held.group).some((p) => forPack(stepsIn(held.steps), p, own) !== forPack(stepsIn(next.steps), p, own));
  const newName = foldBook(held.name) !== foldBook(next.name);
  const others = async (): Promise<BookSeen> => {
    const seen = await how.read();
    return { ...seen, entries: seen.entries.filter((e) => e.id !== held.id) };
  };
  const look = async (): Promise<Omit<Look, 'checked'> & { checked: boolean | null }> => (newSteps || newName
    ? compare({ name: next.name, group: held.group, steps: next.steps }, { saveAnyway: how.saveAnyway || !newSteps, name: newName }, others)
    : { no: null, checked: null, twin: false });

  const seen = await look();
  if (seen.no) return seen.no;
  const done = await how.write();
  if (isTaken(done.error)) return (await look()).no ?? { outcome: 'conflict' };
  return done.error ? { outcome: 'error', error: done.error } : { outcome: 'saved', row: done.data, checked: seen.checked };
}

/** One of many that were not saved. `existing` null = the shelf refused the name, or it is a row this person does not see. */
export interface NotBrought { key: string; name: string; code: 'already_in_book' | 'name_taken'; existing: Existing | null }

/**
 * Many workouts at once, for everybody, each compared with the book and with the ones before it. What is there is told, the others are saved.
 * `insert` gets the rows to write by their key, and writes all of them or none.
 */
export async function saveManyGuarded(wanted: ReadonlyArray<{ key: string; name: string; steps: unknown }>, how: {
  shelf: string;
  saveAnyway: (key: string) => boolean;
  read: () => Promise<BookSeen>;
  insert: (rows: Array<{ key: string; id: string }>) => Promise<{ error: unknown }>;
}): Promise<{ outcome: 'done'; written: number; duplicates: NotBrought[]; checked: boolean; /** The book as it was read. */ seen: BookEntry[] } | { outcome: 'error'; error: unknown }> {
  const readBook = async (): Promise<BookSeen> => {
    try {
      const seen = await how.read();
      return { ...seen, entries: [...seen.entries] };
    } catch (err) {
      notRead(err);
      return { entries: [], complete: false };
    }
  };
  let book = await readBook();
  const seen = [...book.entries];
  let duplicates: NotBrought[] = [];
  const go: Array<{ key: string; id: string }> = [];
  for (const { key, name, steps } of wanted) {
    const w = { name, group: null, steps };
    const { no, twin } = judge(w, book.entries, { saveAnyway: how.saveAnyway(key), name: true });
    if (no) { duplicates.push({ key, name, code: no.outcome, existing: no.existing }); continue; }
    const id = twin ? randomUUID() : firstId(how.shelf, w);
    go.push({ key, id });
    book.entries.push({ id, ...w });
  }
  if (!go.length) return { outcome: 'done', written: 0, duplicates, checked: book.complete, seen };
  const all = await how.insert(go);
  if (!all.error) return { outcome: 'done', written: go.length, duplicates, checked: book.complete, seen };
  if (!isTaken(all.error)) return { outcome: 'error', error: all.error };

  // One of them was saved in between, or its first id is in use: one by one, so the others still go in.
  duplicates = [];
  let written = 0;
  let checked = true;
  let failure: unknown = null;
  book = await readBook();
  for (const { key, name, steps } of wanted) {
    let again = false;
    const done = await saveGuarded<string>({ name, group: null, steps }, {
      shelf: how.shelf,
      saveAnyway: how.saveAnyway(key),
      read: async () => {
        if (again) book = await how.read();
        again = true;
        return book;
      },
      insert: async (first) => {
        const id = first ?? randomUUID();
        const { error } = await how.insert([{ key, id }]);
        return { data: error ? null : id, error };
      },
    });
    if (done.outcome === 'saved') {
      written += 1;
      checked = checked && done.checked;
      book.entries.push({ id: done.row, name, group: null, steps });
    } else if (done.outcome === 'error') failure = done.error;
    else if (done.outcome === 'conflict') duplicates.push({ key, name, code: 'name_taken', existing: null });
    else duplicates.push({ key, name, code: done.outcome, existing: done.existing });
  }
  if (failure && !written && !duplicates.length) return { outcome: 'error', error: failure };
  return { outcome: 'done', written, duplicates, checked: checked && book.complete, seen };
}
