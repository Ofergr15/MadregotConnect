import type { ParsedWorkout, RestNotWritten, WorkoutStep } from './types';

/**
 * `entry_same_result`: the rests of a reading that the coach may not have written (`restsNotWritten` of the answer). A rest is never
 * taken off here: it is said, and the coach decides.
 *
 *  - a text that a model read is compared with the text of the workout's day;
 *  - of a photo or a PDF only the model saw the page, so it says it for each rest (`written` on the step). Only a plain `true` is
 *    written and only a plain `false` is not. "unsure", nothing, or anything else is not known;
 *  - a text that the typed plan's own reader understood has only rests that it read.
 *
 * When in doubt it is "unknown", never written.
 */

/** Where the reading came from. `text` undefined = it was typed, and which part of it is this workout's is not known. */
export type RestSource = { by: 'page' } | { by: 'text'; text: string | undefined } | { by: 'reader' };

/** The model's own word about a rest. On the step until the plan is answered, and never in it. */
type Told = WorkoutStep & { written?: unknown };

const isRest = (s: WorkoutStep) => (s.type === 'rest' || s.type === 'recovery') && !s.repeatSteps?.length;

function restsOf(steps: WorkoutStep[], at: number[] = []): Array<{ step: Told; path: number[] }> {
  return steps.flatMap((step, i) => (step.repeatSteps?.length ? restsOf(step.repeatSteps, [...at, i]) : isRest(step) ? [{ step, path: [...at, i] }] : []));
}

export function restsNotWritten(w: ParsedWorkout, from: RestSource): RestNotWritten[] {
  const rests = from.by === 'reader' ? [] : restsOf(w.steps ?? []);
  if (!rests.length) return [];
  const said: Said[] = from.by === 'text' ? inText(rests.map((r) => r.step), from.text)
    : rests.map(({ step }) => (step.written === true ? 'yes' : step.written === false ? 'no' : 'unknown'));
  return rests.flatMap(({ path }, i) => {
    const written = said[i];
    return written === 'yes' ? [] : [{ dayOfWeek: w.dayOfWeek, partIndex: w.partIndex ?? 1, stepPath: path, written }];
  });
}

/** The steps as they are saved: without the model's word. */
export function withoutTold(steps: WorkoutStep[]): WorkoutStep[] {
  return steps.map((s) => {
    const { written: _written, ...step } = s as Told;
    return step.repeatSteps ? { ...step, repeatSteps: withoutTold(step.repeatSteps) } : step;
  });
}

// ── a text ─────────────────────────────────────────────────────────────────────────────

type Said = 'yes' | 'no' | 'unknown';
type Unit = 'time' | 'distance';
/** A length in the text. A number with no unit can be more than one. */
interface Length { unit: Unit; low: number; high: number }
/** A place where the text says a rest. `each`: it is said once for many ("בין החזרות"). `soft`: an easy part, a rest only by its length. */
interface Mention { lengths: Length[]; each: boolean; soft: boolean }

const word = (words: string) => String.raw`(?<![\u0590-\u05FF])(?:${words})(?![\u0590-\u05FF])`;
const REST = String.raw`${word("[בוהל]?ה?(?:מנוחה|מנוחות|מנוחת|הליכה|הליכות|עמידה|הפסקה|הפסקות|התאוששות|ג['׳’]?וג(?:ינג)?)|מנ['׳’]|לנוח|ללכת")}|\b(?:rest|recovery|recover|walk(?:ing)?|jog(?:ging)?|standing|break)\b`;
const EASY = String.raw`${word('קל|קלה|קלות|שחרור')}|\b(?:easy|float)\b`;
/** "בלי מנוחה" says there is none. */
const NONE = new RegExp(String.raw`(?:${word('בלי|ללא|אין|בלא')}|\b(?:no|without)\b)\s+(?:${REST})`, 'gi');
const EACH = new RegExp(String.raw`${word('[וב]?בין|[בל]?כל|אחרי כל')}|\b(?:between|each|every|all)\b`, 'i');

/** Lengths in words, as numbers. The longer ones first. */
const IN_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['דקה וחצי', '90 שניות'], ['שתי דקות וחצי', '150 שניות'], ['חצי דקה', '30 שניות'], ['דקותיים|דקתיים|שתי דקות', '2 דקות'], ['שלוש דקות', '3 דקות'],
  ['ארבע דקות', '4 דקות'], ['חמש דקות', '5 דקות'], ['דקה', '1 דקות'],
];
const plain = (text: string) => IN_WORDS.reduce((t, [was, now]) => t.replace(new RegExp(word(was), 'g'), now),
  text.replace(/(\d)\s*(?:דקות|דק['׳’]?)\s+וחצי/g, '$1.5 דקות').replace(/(?<![\d.])1\s*דקה/g, '1 דקות'));

const N = String.raw`\d{1,5}(?:[.,]\d{1,2})?`;
const LENGTH = new RegExp(
  String.raw`(?<![\d:.,])(?:(\d{1,2}):([0-5]\d)(?![\d:])|(${N})(?:\s*[-–—]\s*(${N}))?(?![\d:])\s*`
  + String.raw`(?:(שניות|שנ['׳’]?|ש['׳’]|["״”]|''|sec(?:ond)?s?|s)|(דקות|דק['׳’]?|ד['׳’]|['׳’]|min(?:ute)?s?)|(ק["״׳']{0,2}מ|קילומטר(?:ים)?|km|k)|(מטר(?:ים)?|מ['׳’]?|m))?(?![\u0590-\u05FFa-z]))`, 'gi');

function lengthsOf(m: RegExpMatchArray): Length[] {
  if (m[1]) {
    const sec = Number(m[1]) * 60 + Number(m[2]);
    return [{ unit: 'time', low: sec, high: sec }];
  }
  const ends = [m[3], m[4] ?? m[3]].map((t) => Number(t.replace(',', '.')));
  const of = (unit: Unit, by: number): Length => ({ unit, low: Math.min(...ends) * by, high: Math.max(...ends) * by });
  if (m[5]) return [of('time', 1)];
  if (m[6]) return [of('time', 60)];
  if (m[7]) return [of('distance', 1000)];
  if (m[8]) return [of('distance', 1)];
  return [of('time', 1), of('distance', 1), ...(ends[1] <= 10 ? [of('time', 60)] : [])];
}

/** Every length of a piece of text, where it is. The length of a set ("3x45 שנ") is of what is run, never of a rest. */
const lengthsIn = (text: string) => [...text.matchAll(LENGTH)].map((m) => ({
  from: m.index!, to: m.index! + m[0].length, set: /\d\s*[x×*]\s*$/i.test(text.slice(0, m.index!)), lengths: lengthsOf(m),
}));

function mentionsIn(text: string): Mention[] {
  const words = new RegExp(`(${REST})|${EASY}`, 'gi');
  return text.split(/[,;\n+()]|\.(?!\d)/).flatMap((piece) => {
    const lengths = lengthsIn(piece);
    const found: Array<{ from: number; to: number; soft: boolean }> = [];
    for (const m of piece.matchAll(words)) {
      const last = found[found.length - 1];
      const to = m.index! + m[0].length;
      // "מנוחה בהליכה קלה" is one rest.
      if (last && !/\d/.test(piece.slice(last.to, m.index!))) { last.to = to; last.soft &&= !m[1]; } else found.push({ from: m.index!, to, soft: !m[1] });
    }
    return found.map((f, i) => ({
      soft: f.soft,
      each: EACH.test(piece),
      lengths: [
        ...(lengths.filter((l) => !l.set && l.to <= f.from && l.from >= (found[i - 1]?.to ?? 0)).slice(-1)),
        ...(lengths.filter((l) => !l.set && l.from >= f.to && l.to <= (found[i + 1]?.from ?? piece.length)).slice(0, 1)),
      ].flatMap((l) => l.lengths),
    }));
  });
}

const fits = (step: WorkoutStep, l: Length) => step.durationType === l.unit && step.durationValue! >= l.low - 0.5 && (step.durationMaxValue ?? step.durationValue!) <= l.high + 0.5;

/** For each rest, whether the text says it. */
function inText(rests: WorkoutStep[], typed: string | undefined): Said[] {
  if (!typed?.trim()) return rests.map(() => 'unknown');
  const text = plain(typed).replace(NONE, ' ');
  const mentions = mentionsIn(text);
  const hard = mentions.filter((m) => !m.soft);
  const all = lengthsIn(text).flatMap((l) => l.lengths);
  const key = (s: WorkoutStep) => (s.durationType !== 'open' && s.durationValue ? `${s.durationType} ${s.durationValue}` : 'open');
  const fitting = (s: WorkoutStep) => (key(s) === 'open' ? hard.filter((m) => !m.lengths.length) : mentions.filter((m) => m.lengths.some((l) => fits(s, l))));
  // What the text says and no rest of the reading has: it may be one of those that did not fit.
  const used = new Set(rests.flatMap(fitting));
  const left = hard.some((m) => !used.has(m));
  return rests.map((s) => {
    const places = fitting(s);
    // The text says fewer of them than were read, and which of them it says is not known.
    if (places.length) return places.some((m) => m.each) || rests.filter((r) => key(r) === key(s)).length <= places.length ? 'yes' : 'unknown';
    return left || (key(s) !== 'open' && all.some((l) => fits(s, l))) ? 'unknown' : 'no';
  });
}
