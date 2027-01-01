/**
 * The club shelf of the workout book in order (switch `workout_book_tidy`, off). A coach's weeks name their workouts by the day
 * ("שבת", "שלישי - ערב אופציה"), so the shelf holds the same easy run under every day's name, a name says nothing, and a long run
 * with blocks stands among the intervals. Here every workout gets:
 *
 * - a NAME from its main part ("7 × 1 ק״מ", "14 + 7 + 7 ק״מ", "קל 45–65 דק׳"), with the coach's own name kept in front of it;
 * - its KIND from that main part, out of the six the library has;
 * - ONE place: the same main part on other days, or in other paces, is the same workout. The newest stays, with all the days.
 *
 * Pure and only for reading: nothing is written, moved or deleted, every id stays that of the row it came from, and with the switch off the
 * shelf is as it was. A workout somebody saved by hand keeps its own name, kind and place.
 */
import type { WorkoutStep } from '@/lib/ai/types';
import { workoutKey, type BookItem } from './library-history';
import type { LibraryType } from './library';

type Unit = 'm' | 's';
interface Leg { v: number | null; max: number | null; unit: Unit; pace: number | null; note: string; rest: boolean; jog: boolean; hill: boolean; type: WorkoutStep['type'] }
/** One thing to do: a single run or rest, or a set. */
interface Piece { n: number; legs: Leg[]; set: boolean }
/** What stands between the warm-up and the cool-down. `n` rounds of `parts`. */
interface Part { n: number; legs: Leg[]; rest: Leg | null }
interface Main { rounds: number; parts: Part[] }

export interface Tidied {
  /** By its steps alone, and as it is said after the coach's own name. */
  name: string;
  said: string;
  coach: string;
  type: LibraryType;
  /** The same key, the same workout. */
  key: string;
  rest: string;
  notWorkout: boolean;
}

/** No pack's easy run is this fast, and no pack's work is this slow: seconds per km. */
const WORK_PACE = 275;
const LONG_M = 20000;
const LONG_S = 95 * 60;
/** Less fast running than this beside an easy run does not make it a quality session. */
const SMALL_S = 8 * 60;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const bare = (s: string): string => s.replace(/[\u200e\u200f\u2066-\u2069"'׳״”“’]/g, '').replace(/\s+/g, ' ').trim();

// ── reading the steps ──

function leg(s: WorkoutStep, about = ''): Leg {
  const note = bare(s.notes ?? '');
  const paces = [num(s.targetPaceMinPerKm), num(s.targetPaceMaxPerKm)].filter((p): p is number => p !== null);
  let v = s.durationType === 'open' ? null : num(s.durationValue);
  let max = num(s.durationMaxValue);
  let unit: Unit = s.durationType === 'distance' ? 'm' : 's';
  // "45 – 65 דק׳ ריצה קלה": an open step says its length in words.
  const said = note.match(/(\d{1,3})\s*(?:[-–—]\s*(\d{1,3}))?\s*דק/);
  // An old import kept 70 minutes as 4,200 metres.
  const isMinutes = !!said && unit === 'm' && v !== null && Number(said[1]) >= 20 && v === Number(said[1]) * 60;
  if (said && (v === null || isMinutes || (unit === 's' && Number(said[1]) * 60 === v))) {
    v = Number(said[1]) * 60;
    max = said[2] ? Number(said[2]) * 60 : max;
    unit = 's';
  }
  const km = v === null ? note.match(/(\d{1,2}(?:\.\d+)?)\s*(?:קמ|km)/i) : null;
  if (km) { v = Number(km[1]) * 1000; unit = 'm'; }
  const jog = /ג.?וג|קל/.test(note);
  return { v, max: max && v && max > v ? max : null, unit, pace: paces.length ? Math.max(...paces) : null, note, jog, hill: /עלי+ה|עליות/.test(note) || (/עליות/.test(about) && s.type !== 'rest' && s.type !== 'recovery'), type: s.type,
    // A "rest" with a pace is running: "500 מ׳ ב-3:20, 500 מ׳ ב-4:15".
    rest: (s.type === 'rest' || s.type === 'recovery') && !paces.length && !/מהיר/.test(note) };
}

function pieces(steps: WorkoutStep[]): Piece[] {
  return steps.flatMap((s): Piece[] => {
    const inner = s.repeatSteps ?? [];
    if (!inner.length) return [{ n: num(s.repeatCount) ?? 1, legs: [leg(s)], set: (num(s.repeatCount) ?? 1) > 1 }];
    // A set of sets: its rounds one after another.
    if (inner.some((x) => x.repeatSteps?.length)) return Array.from({ length: num(s.repeatCount) ?? 1 }, () => pieces(inner)).flat();
    return [{ n: num(s.repeatCount) ?? 1, legs: inner.map((x) => leg(x, s.notes ?? '')), set: true }];
  });
}

const secOf = (l: Leg): number => (l.v === null ? 0 : l.unit === 's' ? l.v : (l.v / 1000) * (l.pace ?? 300));
const metersOf = (l: Leg): number => (l.v === null ? 0 : l.unit === 'm' ? l.v : (l.v / (l.pace ?? 300)) * 1000);
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const runs = (p: Piece | Part): Leg[] => p.legs.filter((l) => !l.rest);
const isShort = (l: Leg): boolean => l.v !== null && (l.unit === 's' ? l.v <= 90 : l.v <= 500);
const isStride = (l: Leg): boolean => !l.hill && (l.v === null ? /מתגבר/.test(l.note) : l.unit === 's' ? l.v <= 30 : l.v <= (/משוחרר/.test(l.note) ? 300 : 150));
const FAST_WORDS = /מתגבר|משוחרר|מהיר|חזק|מקס|all out|test|טסט/i;
const isEasy = (l: Leg): boolean => {
  if (l.pace !== null) return l.pace > WORK_PACE;
  if (l.unit === 's' && (l.v ?? 0) >= 20 * 60) return true;
  return !l.hill && (/קלה|קל |בינוני/.test(`${l.note} `) || (!FAST_WORDS.test(l.note) && !isShort(l)));
};
const onlyRest = (p: Piece): boolean => p.legs.every((l) => l.rest);

/** Minutes in turns without a pace, "קל, בינוני, קשה", are the work. */
const areTurns = (p: Piece): boolean => p.n > 1 && runs(p).length > 1 && runs(p).every((l) => l.pace === null && isShort(l));
/** Strides: one short run and a rest, a few times. */
const areStrides = (p: Piece): boolean => {
  const r = runs(p);
  return r.length === 1 && isStride(r[0]) && (/מתגבר|משוחרר/.test(r[0].note) || (p.set && p.n * secOf(r[0]) <= 5 * 60));
};
/** How many: of a set, or as the coach wrote it ("4-6 מתגברות של 20 שניות"). */
const stridesIn = (p: Piece): [number, number] => {
  const said = p.set ? null : runs(p)[0]?.note.match(/(\d{1,2})(?:\s*[-–—]\s*(\d{1,2}))?\s*מתגברות/);
  return said ? [Number(said[1]), Number(said[2] ?? said[1])] : areStrides(p) ? [p.n, p.n] : [0, 0];
};

interface Read {
  main: Piece[]; easy: Piece[]; strides: string;
  /** It starts as a quality session does: a few short steps up. */
  steps: boolean;
  all: Piece[];
}

/** What is the work, what is the easy running around it, and how many strides. */
function read(all: Piece[]): Read {
  const isLight = (p: Piece): boolean => onlyRest(p) || areStrides(p) || (!areTurns(p) && runs(p).every((l) => l.type === 'warmup' || l.type === 'cooldown' || isEasy(l)));
  const main: Array<Piece | null> = all.map((p) => (isLight(p) ? null : p));
  // The short steps up before the work ("45 שנ׳ ב-3:40, 3:30, 3:20"), when there is work after them.
  const isStep = (p: Piece | null): boolean => !!p && runs(p).length === 1 && !runs(p)[0].hill && isShort(runs(p)[0]) && p.n * secOf(runs(p)[0]) <= 4 * 60;
  const first = main.findIndex((p) => p !== null);
  let end = first;
  while (end >= 0 && end < main.length && (main[end] === null ? onlyRest(all[end]) || areStrides(all[end]) : isStep(main[end]))) end++;
  const rest = main.slice(Math.max(end, 0)).filter((p): p is Piece => p !== null);
  const leads = main.slice(first < 0 ? 0 : first, Math.max(end, 0)).filter((p): p is Piece => p !== null);
  const isLead = leads.length > 1 && leads.length <= 6;
  const hasMore = sum(rest.map(workSec)) > sum(leads.map(workSec));
  if (isLead && hasMore) for (let i = first; i < end; i++) main[i] = null;
  // Only the steps and no work after them: the import lost the main part, or it is a warm-up by itself.
  if (isLead && !hasMore && leads.every((p) => p.n === 1 && workSec(p) <= 60) && all.some(areStrides)) main.fill(null);
  if (isLead && !rest.length && leads.every((p) => p.n === 1 && workSec(p) <= 60)) main.fill(null);
  const strides = all.map(stridesIn).reduce<[number, number]>((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
  const from = main.findIndex((p) => p !== null);
  const to = main.length - 1 - [...main].reverse().findIndex((p) => p !== null);
  return {
    // The rests between the parts belong to the work.
    main: from < 0 ? [] : all.slice(from, to + 1).filter((p, i) => main[from + i] !== null || onlyRest(p)),
    easy: all.filter((p) => !onlyRest(p) && !areStrides(p) && !areTurns(p) && runs(p).every(isEasy)),
    strides: !strides[1] ? '' : strides[0] === strides[1] ? String(strides[0]) : strides.join('–'),
    steps: isLead,
    all,
  };
}
const workSec = (p: Piece): number => p.n * sum(runs(p).map(secOf));

// ── the main part in a few words ──

const amountKey = (l: Leg): string => `${l.v ?? '?'}${l.max ? `-${l.max}` : ''}${l.unit}`;
const partKey = (p: Part): string => `${p.n}(${p.legs.map((l) => (l.rest ? 'r' : '') + amountKey(l)).join(',')})`;

const partSec = (p: Part): number => p.n * sum(runs(p).map(secOf));

/** The parts one after another: the same runs in a row are one set, and a repeated row of parts is rounds. */
function mainOf(all: Piece[]): Main {
  const parts: Part[] = [];
  for (const p of all) {
    const last = parts[parts.length - 1];
    if (!onlyRest(p)) parts.push({ n: p.n, legs: p.legs, rest: null });
    else if (last) last.rest ??= p.legs[0];
  }
  const runKey = (p: Part): string => runs(p).map(amountKey).join(',');
  const rounds = (row: Part[]): Main | null => {
    for (let size = 1; size <= row.length / 2; size++) {
      if (row.length % size === 0 && row.every((p, i) => p.n === row[i % size].n && runKey(p) === runKey(row[i % size]))) {
        return size === 1 && (row[0].n === 1 || !row[0].rest) ? null : { rounds: row.length / size, parts: row.slice(0, size) };
      }
    }
    return null;
  };
  // Three sets of 90-60-30-15 are not twelve parts. A row of sets of one length is one set, said below.
  const sets = rounds(parts);
  if (sets && new Set(sets.parts.map(runKey)).size > 1) return sets;
  const out: Part[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    const ends = last && p.n === 1 && runs(p).length === 1 && last.n > 1 && runs(last).length > 1 && amountKey(runs(last)[0]) === amountKey(p.legs[0]);
    // The last of "9 × (מהיר / קל)" has nothing after it.
    if (ends) { last.n += 1; last.rest = p.rest; continue; }
    // Runs with a rest between them are a set; without one they are one long run in blocks. A rest of its own between two sets parts them.
    const one = last && (last.n === 1 || p.n === 1);
    const isNext = last && runKey(last) === runKey(p) && (last.legs.some((l) => l.rest) ? one || !last.rest : one && !!last.rest);
    if (isNext) { last.legs = last.legs.some((l) => l.rest) ? last.legs : p.legs; last.n += p.n; last.rest = p.rest ?? last.rest; } else out.push({ ...p });
  }
  // A few short fast ones after an hour's work are its ending and not a part of it.
  const end = out[out.length - 1];
  if (out.length > 1 && end.n > 1 && runs(end).every((l) => !l.hill && l.unit === 'm' && (l.v ?? 0) <= 300) && 12 * partSec(end) < sum(out.map(partSec))) out.pop();
  return rounds(out) ?? { rounds: 1, parts: out };
}

const trim = (n: number): string => String(Math.round(n * 100) / 100);
function amount(l: Leg): { v: string; unit: string } {
  if (l.v === null) return { v: '', unit: '' };
  if (l.unit === 'm') return l.v >= 1000 ? { v: trim(l.v / 1000), unit: 'ק״מ' } : { v: trim(l.v), unit: 'מ׳' };
  if (l.v < 120 && l.v % 60 !== 0) return { v: trim(l.v), unit: 'שנ׳' };
  const m = l.v / 60;
  return { v: (Number.isInteger(m) ? String(m) : `${Math.floor(m)}:${String(l.v % 60).padStart(2, '0')}`) + (l.max ? `–${trim(l.max / 60)}` : ''), unit: 'דק׳' };
}
/** "90-60-30-15 שנ׳", "1 ק״מ / 500 מ׳": the unit once when it is one. */
function joined(ls: Leg[], by: string): string {
  // "90-60-30-15 שנ׳" and not "90 שנ׳, 1 דק׳, 30 שנ׳".
  const inSeconds = ls.length > 1 && ls.every((l) => l.unit === 's' && (l.v ?? 999) <= 90) && ls.some((l) => (l.v ?? 0) % 60 !== 0);
  const as = ls.map((l) => (inSeconds ? { v: String(l.v), unit: 'שנ׳' } : amount(l))).filter((a) => a.v);
  if (as.length && as.every((a) => a.unit === as[0].unit)) return `${as.map((a) => a.v).join(by)} ${as[0].unit}`;
  return as.map((a) => `${a.v} ${a.unit}`).join(by.trim() === '-' ? ', ' : by);
}

const isOneRun = (p: Part): boolean => runs(p).length === 1;
const isEven = (p: Part): boolean => runs(p).every((l) => amountKey(l) === amountKey(runs(p)[0]));
function saidPart(p: Part): string {
  const r = runs(p);
  const hills = r.every((l) => l.hill);
  if (r.length === 1) return p.n > 1 ? `${p.n} ${hills ? 'עליות ' : ''}× ${joined(r, '')}` : joined(r, '');
  // A long round in many equal pieces is said by its length.
  if (r.length > 3 && isEven(p)) return `${p.n} × ${joined([{ ...r[0], v: (r[0].v ?? 0) * r.length }], '')}`;
  return `${p.n} ${hills ? 'עליות ' : ''}× (${joined(r, ' / ')})`;
}
/** A row of singles: "14 + 7 + 7 ק״מ", "7 × 5 ק״מ רצוף", "3 × (5-4-3-2-1 דק׳)". */
function saidRow(row: Part[]): string {
  const same: Array<{ n: number; leg: Leg }> = [];
  for (const p of row) {
    const last = same[same.length - 1];
    if (last && amountKey(last.leg) === amountKey(runs(p)[0])) last.n += 1;
    else same.push({ n: 1, leg: runs(p)[0] });
  }
  if (row.length <= 4) return joined(row.map((p) => runs(p)[0]), ' + ');
  if (same.length === 1) return `${same[0].n} × ${joined([same[0].leg], '')} רצוף`;
  if (same.every((x) => x.n === same[0].n)) return same[0].n === 1 && same.length <= 5 ? joined(same.map((x) => x.leg), ' + ')
    : same[0].n > 1 ? `${same[0].n} × (${joined(same.map((x) => x.leg), '-')})` : inPieces(row);
  return inPieces(row);
}
const inPieces = (row: Part[]): string => {
  const m = sum(row.map((p) => (runs(p)[0].unit === 'm' ? runs(p)[0].v ?? 0 : 0)));
  const sec = sum(row.map((p) => (runs(p)[0].unit === 's' ? runs(p)[0].v ?? 0 : 0)));
  return `${[m ? `${trim(m / 1000)} ק״מ` : '', sec ? `${Math.round(sec / 60)} דק׳` : ''].filter(Boolean).join(' + ')} ב-${row.length} קטעים`;
};
function saidMain(m: Main): string {
  // "90-60-30-15 שנ׳": every part is out and back in one length.
  const isRow = m.parts.length > 2 && m.parts.every((p) => isEven(p) && runs(p).length > 1 && runs(p)[0].unit === 's');
  if (isRow) return `${m.rounds > 1 ? `${m.rounds} סטים של ` : ''}${joined(m.parts.map((p) => runs(p)[0]), '-')}`;
  if (m.rounds > 1) {
    const singles = m.parts.length > 1 && m.parts.every((p) => p.n === 1 && isOneRun(p));
    return `${m.rounds} סטים של ${singles ? joined(m.parts.map((p) => runs(p)[0]), '-') : m.parts.map(saidPart).join(' + ')}`;
  }
  const out: string[] = [];
  const until = (i: number, ok: (p: Part) => boolean): number => { let j = i; while (j < m.parts.length && ok(m.parts[j])) j++; return j; };
  for (let i = 0; i < m.parts.length;) {
    const { n } = m.parts[i];
    const j = until(i, (p) => p.n === n && isOneRun(p) && !runs(p)[0].hill);
    if (j - i > 1 && (n === 1 || j - i > 2)) {
      const row = m.parts.slice(i, j);
      out.push(n === 1 ? saidRow(row) : `${n} × (${joined(row.map((p) => runs(p)[0]), '-')})`);
      i = j;
      continue;
    }
    out.push(saidPart(m.parts[i]));
    i++;
  }
  return out.join(' + ');
}
const saidRest = (m: Main): string => {
  const rest = m.parts.flatMap((p) => [...p.legs.filter((l) => l.rest), ...(p.rest ? [p.rest] : [])]).find((l) => l.v !== null);
  return rest ? `${joined([rest], '')} ${rest.jog ? 'ג׳וג' : 'מנוחה'}` : '';
};

// ── the coach's own name ──

const DAY = '(?:יום\\s+)?(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)';
const DAYS = new RegExp(`(?<![א-ת])(?:יום\\s+)?${DAY}(?![א-ת])`, 'g');
const NOTHING = /(?<![א-ת])(?:בוקר|ערב|צהריים|אופציה|אופציונלי|אימון|יום|חופשי)(?![א-ת])/g;
/** What is left of a name without the day, or ''. */
export function ownName(name: string): string {
  return name.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(DAYS, ' ').replace(NOTHING, ' ')
    .replace(/[()|/+,:·.–—-]+(?=\s|$)|(?<=^|\s)[()|/+,:·.–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
}
/** Words that say only the kind, which the book shows anyway. */
const PLAIN = /(?<![א-ת])(?:ו?ל?אימון|ריצה|ריצת|קלה?|שחרור|ו?טמפו|כוח|ארוכה|ארוכים|אינטרוולים|פא?רטלק|אפשרי|ו?רצוי)(?![א-ת])/g;
/** A title of the coach, or ''. Not the steps again ("120 דק׳"), not a sentence, and not the import's own English. */
const title = (s: string): string => {
  const t = ownName(s);
  return !t || /^\d/.test(t) || !bare(t.replace(PLAIN, ' ').replace(/[^א-תa-z]/gi, ' ')) ? '' : t;
};
const coachName = (i: BookItem): string => {
  const about = String(i.workout.description ?? '').trim();
  return title(i.name) || (about.length <= 32 && /[א-ת]|medio/i.test(about) && !/(?<![א-ת])(?:או|לאימון)(?![א-ת])/.test(about) ? title(about) : '');
};

// ── one workout ──

function easyName(r: Read): { name: string; key: string } {
  const last = r.easy.filter((p) => runs(p).some((l) => l.v !== null));
  const one = last.length === 1 ? runs(last[0]) : [];
  const meters = sum(last.map((p) => p.n * sum(runs(p).map((l) => (l.unit === 'm' ? l.v ?? 0 : 0)))));
  const seconds = sum(last.map((p) => p.n * sum(runs(p).map((l) => (l.unit === 's' ? l.v ?? 0 : 0)))));
  const len = one.length === 1 ? joined(one, '')
    : [meters ? `${trim(meters / 1000)} ק״מ` : '', seconds ? `${Math.round(seconds / 60)} דק׳` : ''].filter(Boolean).join(' + ');
  return { name: `קל ${len}`.trim(), key: `easy|${len}|${r.strides}` };
}

/** What a workout is, by its steps. Pure. */
export function tidied(i: BookItem): Tidied {
  const r = read(pieces(Array.isArray(i.workout.steps) ? i.workout.steps as WorkoutStep[] : []));
  const coach = coachName(i);
  const about = String(i.workout.description ?? '');
  const saysFartlek = /fartlek|פא?רטלק/i.test(i.name) || /פא?רטלק|^fartlek/i.test(about);
  const m = mainOf(r.main);
  const work = sum(r.main.map(workSec));
  const easyS = sum(r.easy.map(workSec));
  const steps = sum(r.all.map((p) => p.n * sum(p.legs.filter((l) => !l.rest || l.jog).map(metersOf))));
  const meters = i.distanceKm ? i.distanceKm * 1000 : steps;
  const isLong = meters >= LONG_M || easyS + work >= LONG_S;
  // The old import's minutes as metres again, where the note does not say so: an hour that stands as 3.6 km of a 13 km workout.
  if (r.easy.length === 1 && !r.main.length && steps * 2 < meters) for (const l of runs(r.easy[0])) if (l.unit === 'm' && l.v && l.v >= 1800 && l.v % 60 === 0) l.unit = 's';
  const e = easyName(r);

  if (!r.main.length && r.steps) {
    // The steps up and nothing after them: a warm-up that stands by itself, or a workout whose main part the import lost.
    const hasEnd = r.all.some((p) => p.legs.some((l) => l.type === 'cooldown' || l.type === 'active'));
    return { name: 'חסר החלק העיקרי', said: 'חסר החלק העיקרי', coach, type: i.type, key: `lost|${i.id}`, rest: '', notWorkout: !hasEnd };
  }
  // Easy running, with at most a few fast minutes in it.
  if (!r.main.length || (!r.steps && work < SMALL_S && easyS > 3 * work)) {
    const isNamedLong = /ארוכה/.test(`${i.name} ${about}`) || (isLong && easyS >= LONG_S);
    const said = (isNamedLong ? e.name.replace(/^קל/, 'ארוכה') : e.name) + (r.main.length ? ` + ${saidMain(m)}` : '')
      + (r.strides ? ` + ${r.strides} מתגברות` : '');
    return { name: said, said, coach: '', type: isNamedLong ? 'long_run' : 'easy', key: e.key + (r.main.length ? saidMain(m) : ''), rest: '', notWorkout: false };
  }

  const isFloat = (p: Part): boolean => p.n > 1 && runs(p).length >= 2 && !p.legs.some((l) => l.rest);
  const all = sum(m.parts.map(partSec));
  const isFartlek = saysFartlek || (sum(m.parts.filter(isFloat).map(partSec)) > all / 2
    && m.parts.filter(isFloat).every((p) => runs(p).length <= 3 && runs(p).every((l) => (l.v ?? 0) <= (l.unit === 's' ? 600 : 1000))));
  // Repeats with a rest. A few hills before an hour's run do not make it intervals.
  const rested = m.parts.filter((p) => (p.n > 1 || m.rounds > 1) && !isFloat(p) && (p.rest || p.legs.some((l) => l.rest)));
  const isSets = sum(rested.map(partSec)) > all / 4 || /אינטרוולים|^(?:pyramid )?interval/i.test(`${i.name} ${about}`.trim()) || /^(?:pyramid )?interval/i.test(about);
  const type: LibraryType = isFartlek ? 'fartlek' : isSets ? 'intervals' : isLong ? 'long_run' : 'tempo';
  const isOne = m.rounds === 1 && m.parts.length === 1 && m.parts[0].n === 1;
  const isTest = r.main.some((p) => p.legs.some((l) => /test|טסט/i.test(l.note)));
  const said = (isTest ? 'טסט ' : '') + saidMain(m);
  const name = !isOne || isTest ? said : type === 'long_run' && r.easy.length ? `ארוכה עם ${said} בקצב` : type === 'tempo' ? `טמפו ${said}` : said;
  return { name, said, coach, type, key: `main|${m.rounds}|${m.parts.map(partKey).join('+')}`, rest: saidRest(m), notWorkout: false };
}

// ── the shelf ──

const dayOf = (i: BookItem): string => (i.plannedOn ?? i.lastSeenAt ?? '').slice(0, 10);

/**
 * The shelf in order. `over` = rows that are out already, because somebody saved a new version of them: what stands for the same workout and
 * is not newer stays out with them, or the edited workout would be back in an older form.
 */
export function tidyBook(items: BookItem[], over: readonly BookItem[] = []): BookItem[] {
  const isHand = (i: BookItem): boolean => !!i.byHand;
  // All the packs of one workout are read as the fastest of them.
  const variants = new Map<string, BookItem[]>();
  for (const i of items) if (!isHand(i)) variants.set(workoutKey(i), [...(variants.get(workoutKey(i)) ?? []), i]);
  const published = new Set(items.filter((i) => i.plannedOn && i.sourcePlanId).map((i) => i.sourcePlanId));
  const lead = (rows: BookItem[]): BookItem => [...rows].sort((a, b) => (a.group ?? 9) - (b.group ?? 9))[0];

  interface Group { all: Array<{ rows: BookItem[]; on: string; is: Tidied }> }
  const groups = new Map<string, Group>();
  for (const rows of variants.values()) {
    const is = tidied(lead(rows));
    // What was left of a week while it was being written: never published, and its week was, without it.
    const isDraft = rows.every((i) => !i.plannedOn && !i.usedOn.length && i.sourcePlanId && published.has(i.sourcePlanId));
    if (is.notWorkout || isDraft) continue;
    const g = groups.get(is.key) ?? { all: [] };
    g.all.push({ rows, on: rows.map(dayOf).sort().reverse()[0], is });
    groups.set(is.key, g);
  }
  const until = new Map<string, string>();
  for (const i of over) {
    const { key } = tidied(i);
    if (dayOf(i) > (until.get(key) ?? '')) until.set(key, dayOf(i));
  }

  const shown: Array<{ rows: BookItem[]; is: Tidied }> = [];
  for (const [key, g] of groups) {
    const left = g.all.filter((v) => v.on > (until.get(key) ?? ''));
    if (!left.length) continue;
    // The newest, and among the same day's the one that has its packs.
    const [best] = [...left].sort((a, b) => b.on.localeCompare(a.on) || Number(b.rows[0].group != null) - Number(a.rows[0].group != null));
    const coach = [best, ...left].map((v) => v.is.coach).find(Boolean);
    const all = left.flatMap((v) => v.rows);
    const usedOn = [...new Set(all.flatMap((i) => i.usedOn))].sort().reverse().slice(0, 10);
    const plannedOn = all.map((i) => i.plannedOn).filter((d): d is string => !!d).sort().reverse()[0] ?? null;
    const firstSeenAt = all.map((i) => i.firstSeenAt).filter((d): d is string => !!d).sort()[0] ?? null;
    shown.push({
      is: coach ? { ...best.is, name: `${coach}, ${best.is.said}` } : best.is,
      rows: best.rows.map((i) => ({ ...i, usedOn, plannedOn, firstSeenAt })),
    });
  }
  // Two workouts with one name differ in the rest: then it is said, and the day when that is not enough.
  const apart = (say: (s: (typeof shown)[number]) => string) => {
    const count = new Map<string, number>();
    for (const s of shown) count.set(s.is.name, (count.get(s.is.name) ?? 0) + 1);
    for (const s of shown) if ((count.get(s.is.name) ?? 0) > 1 && say(s)) s.is = { ...s.is, name: `${s.is.name}, ${say(s)}` };
  };
  apart((s) => s.is.rest);
  apart((s) => dayOf(s.rows[0]).split('-').slice(1).reverse().map(Number).join('.'));
  const out = shown.flatMap(({ rows, is }) => {
    const name = is.name.slice(0, 200);
    return rows.map((i): BookItem => ({ ...i, name, type: is.type, mainKey: is.key, workout: { ...i.workout, name } }));
  });
  const byHand = items.filter(isHand).map((i): BookItem => ({ ...i, mainKey: tidied(i).key }));
  return [...byHand, ...out].sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
}

// ── the academy's shelf ──

/** The little this needs of an entry (lib/academy/library.ts LibraryEntry). */
export interface ShelfEntry { id: string; scope: string; ownerId: string; steps: unknown; useCount: number; lastUsedAt: string | null; kindConfirmed?: boolean }
/** `name` and `type` only for an entry nobody has gone over: what a person chose stays. `hidden` = it says nothing, or stands there twice. */
export interface ShelfTidy { key: string; name?: string; type?: LibraryType; hidden?: true }

/** Percent of threshold as a pace, at the threshold of the club's first pack: only to tell easy from work. */
const THRESHOLD = 203;
type Stored = WorkoutStep & { intensity?: { fastPct?: number; slowPct?: number } | null };
const withPace = (s: Stored): WorkoutStep => {
  const pct = Math.min(num(s.intensity?.slowPct) ?? Infinity, num(s.intensity?.fastPct) ?? Infinity);
  const pace = Number.isFinite(pct) ? { targetPaceMinPerKm: (THRESHOLD / pct) * 100, targetPaceMaxPerKm: (THRESHOLD / pct) * 100 } : {};
  return { ...s, ...pace, ...(s.repeatSteps ? { repeatSteps: (s.repeatSteps as Stored[]).map(withPace) } : {}) };
};

/** What each entry of the academy's book is, by the same rules. The same `key` as a club workout's `mainKey` is the same workout. */
export function tidyShelf(entries: readonly ShelfEntry[]): Map<string, ShelfTidy> {
  const out = new Map<string, ShelfTidy>();
  const there = new Set<string>();
  const isOpen = (e: ShelfEntry): boolean => e.kindConfirmed === false;
  const ahead = (a: ShelfEntry, b: ShelfEntry): number => Number(isOpen(a)) - Number(isOpen(b)) || b.useCount - a.useCount
    || (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.id.localeCompare(b.id);
  for (const e of [...entries].sort(ahead)) {
    const steps = Array.isArray(e.steps) ? (e.steps as Stored[]).map(withPace) : [];
    const is = tidied({ id: e.id, name: '', type: 'easy', distanceKm: null, workout: { name: '', steps } } as unknown as BookItem);
    const isNothing = is.key.startsWith('lost|') || is.key === 'easy||';
    const key = isNothing ? `lost|${e.id}` : is.key;
    const place = `${e.scope}|${e.scope === 'academy' ? '' : e.ownerId}|${key}`;
    const isTwice = there.has(place);
    there.add(place);
    if (!isOpen(e)) { out.set(e.id, { key }); continue; }
    out.set(e.id, { key, name: is.name, type: is.type, ...(isNothing || isTwice ? { hidden: true as const } : {}) });
  }
  return out;
}
